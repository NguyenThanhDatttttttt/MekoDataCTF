"""Chuyển tiếp thao tác quản trị tới bridge nội bộ hoặc bridge thủ công trên máy chủ.

Chỉ quản trị viên đã đăng nhập gọi được. Mã cầu nối nằm ở /app/.host-bridge-token.
"""
import json
import os
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from flask import jsonify, make_response, request

from .authentication import check_session
from .utils import abort_with_error

HOST_BRIDGE = os.environ.get('MEKO_WINDOWS_BRIDGE_URL', 'http://host.docker.internal:18090')
BRIDGE = os.environ.get('MEKO_BRIDGE_URL', HOST_BRIDGE)
TOKEN_FILE = Path('/app/.host-bridge-token')
ACTIONS = ('flag-system/start', 'collector/start', 'collector/stop', 'gateway/start', 'gateway/stop')
OFFLINE = ('Cầu nối chưa chạy. Kiểm tra docker compose ps bridge và docker compose logs bridge.'
           if BRIDGE != HOST_BRIDGE else 'Cầu nối chưa chạy. Dùng python khoi-dong/meko.py bridge trên máy chủ.')
GATEWAY_OFFLINE = 'Gateway dùng bridge trên máy chủ. Chạy python khoi-dong/meko.py bridge hoặc dùng lệnh gateway.'


def _call(method, path, *, gateway=False, timeout=40):
    origin = HOST_BRIDGE if gateway else BRIDGE
    offline = GATEWAY_OFFLINE if gateway else OFFLINE
    try:
        token = TOKEN_FILE.read_text(encoding='ascii').strip()
    except OSError:
        return {'error': offline, 'offline': True}, 503
    req = Request(origin + path, method=method, data=b'' if method == 'POST' else None,
                  headers={'X-Bridge-Token': token})
    try:
        with urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read()), resp.status
    except HTTPError as exc:
        try:
            return json.loads(exc.read()), exc.code
        except ValueError:
            return {'error': f'Cầu nối trả lỗi HTTP {exc.code}.'}, 502
    except (URLError, OSError, ValueError):
        return {'error': offline, 'offline': True}, 503


def host_status():
    check_session()
    data, code = _call('GET', '/status')
    if code == 200 and BRIDGE != HOST_BRIDGE:
        gateway, gateway_code = _call('GET', '/gateway/status', gateway=True, timeout=1)
        if gateway_code == 200:
            gateway_job = gateway.pop('job', None)
            bridge_job = data.get('job')
            if gateway_job and (not bridge_job or gateway_job['started_at'] >= bridge_job['started_at']):
                data['job'] = gateway_job
            data['gateway'] = gateway
    return make_response(jsonify(data), code)


def host_action(action):
    check_session()
    if request.headers.get('Origin') != request.host_url.rstrip('/'):
        abort_with_error('Invalid origin', 403)
    if action not in ACTIONS:
        abort_with_error('Unknown action', 404)
    data, code = _call('POST', '/' + action, gateway=action.startswith('gateway/'))
    return make_response(jsonify(data), code)

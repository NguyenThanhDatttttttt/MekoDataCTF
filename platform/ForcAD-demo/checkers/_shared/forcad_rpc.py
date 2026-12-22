"""Phần chuyển yêu cầu dùng chung cho mọi bài (giao thức checker của ForcAD qua hộp thư RPC).

Chép nguyên từ checkers/meko_boutique/common.py; logic không đổi. Bản ở meko_boutique/
vẫn giữ cho các bài cũ. Bài mới dùng tệp này qua checkers/_template/task.py.
"""
import ipaddress
import errno
import json
import os
from pathlib import Path
import sys
import time
import uuid

# Mỗi bài truyền root=checkers/<bài>/rpc; collect_checker.py đọc đúng thư mục đó
# và chỉ chuyển tiếp đội/lỗ hổng có trong labs/<bài>/lab.json.
ROOT = Path(__file__).resolve().parent / 'rpc'


def diagnostic(stage, identity, payload, exc):
    # Do not log exception messages: JSON errors may contain raw flag data.
    print(json.dumps({'event': 'checker_rpc_error', 'stage': stage,
                      'request_id': identity, 'task': payload.get('task'),
                      'action': payload.get('action'), 'ip': payload.get('ip'),
                      'exception': type(exc).__name__, 'errno': getattr(exc, 'errno', None),
                      'winerror': getattr(exc, 'winerror', None)}), file=sys.stderr, flush=True)


def file_operation(operation, stage, identity, payload, deadline):
    """Retry only transient filesystem errors, never resend a checker action."""
    for attempt in range(5):
        try:
            return operation()
        except OSError as exc:
            diagnostic(stage, identity, payload, exc)
            transient = exc.errno in (errno.EACCES, errno.EBUSY, errno.EAGAIN,
                                     errno.EINTR, errno.ENOENT, getattr(errno, 'ESTALE', -1))
            wait = .05 * (attempt + 1)
            if not transient or attempt == 4 or time.monotonic() + wait >= deadline:
                raise
            time.sleep(wait)


def rpc(payload, timeout=40, root=ROOT):
    identity = uuid.uuid4().hex
    request = root / (identity + '.request.json')
    response = root / (identity + '.response.json')
    temporary = root / (identity + '.tmp')
    deadline = time.monotonic() + timeout
    stage = 'mkdir'
    try:
        file_operation(lambda: root.mkdir(parents=True, exist_ok=True), stage, identity, payload, deadline)
        stage = 'write_request'
        encoded = json.dumps({'id': identity, 'expires': time.time() + timeout, 'payload': payload})
        file_operation(lambda: temporary.write_text(encoded, encoding='utf-8'), stage, identity, payload, deadline)
        stage = 'publish_request'
        file_operation(lambda: os.replace(temporary, request), stage, identity, payload, deadline)
        while time.monotonic() < deadline:
            stage = 'response_exists'
            if response.exists():
                stage = 'read_response'
                encoded = file_operation(lambda: response.read_text(encoding='utf-8'), stage, identity, payload, deadline)
                stage = 'decode_response'
                data = json.loads(encoded)
                stage = 'validate_response'
                if data['id'] != identity or data['status'] not in (101, 102, 103, 104, 110):
                    raise ValueError('Invalid collector response')
                return data
            time.sleep(0.1)
        diagnostic('response_timeout', identity, payload, TimeoutError())
        return {'status': 110, 'public': 'SSH collector unavailable', 'private': ''}
    except (OSError, ValueError, KeyError, TypeError) as exc:
        diagnostic(stage, identity, payload, exc)
        raise
    finally:
        # An unlink error must not override a valid UP/DOWN verdict already read.
        # A separate cleanup budget also lets us try removing all three files.
        for path in (request, response, temporary):
            try:
                file_operation(lambda: path.unlink(missing_ok=True), 'cleanup_' + path.suffix,
                               identity, payload, time.monotonic() + .3)
            except OSError:
                pass


def main(task, root=ROOT):
    try:
        action, ip = sys.argv[1:3]
        if action not in ('check', 'put', 'get'):
            raise ValueError('Invalid action/team')
        ip = str(ipaddress.IPv4Address(ip))
        payload = {'task': task, 'action': action, 'ip': ip}
        if action in ('put', 'get'):
            if len(sys.argv) != 6:
                raise ValueError('Invalid checker arguments')
            payload.update(key=sys.argv[3], locator=sys.argv[3], flag=sys.argv[4])
        result = rpc(payload, root=root)
        print(result.get('public', ''))
        print(result.get('private', ''), file=sys.stderr)
        return result['status']
    except (OSError, ValueError, KeyError, TypeError):
        print('Checker transport failed')
        return 110

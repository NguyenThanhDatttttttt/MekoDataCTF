"""Additive manual recovery API. The existing scheduler, checker and scoring are untouched."""
import json
import hmac
import math
import re
import secrets
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError

from flask import jsonify, request
from lib.storage import competition, round_control, utils
from .authentication import check_session
from .host_bridge import HOST_BRIDGE, TOKEN_FILE
from .utils import abort_with_error

JOB_KEY = 'mekodata:manual-recovery:job'
LOCK_KEY = 'mekodata:manual-recovery:dispatch'
TEAMS = ('team1', 'team2', 'team3')
GROUPS = ('web', 'curveball', 'padding_oracle', 'ecdsa_nonce')


def bridge(method, path, body=None, timeout=25):
    data = json.dumps(body).encode() if body is not None else None
    req = Request(HOST_BRIDGE + '/recovery/' + path, data=data, method=method,
                  headers={'X-Bridge-Token': TOKEN_FILE.read_text().strip(), 'Content-Type': 'application/json'})
    try:
        with urlopen(req, timeout=timeout) as response:
            value = json.load(response)
    except HTTPError as exc:
        raise ValueError('Bộ khôi phục chưa sẵn sàng (HTTP ' + str(exc.code) + ').')
    if 'error' in value and 'ok' not in value:
        raise ValueError(value['error'])
    return value


def gate(c):
    # A read-only snapshot: never acquire the ticker's lifecycle/row lock here.
    c.execute('''SELECT g.enabled,g.resetting,r.phase,r.tick,r.slot,r.lab,
                        r.competition_epoch,r.timing
                 FROM MekodataRoundControl g JOIN MekodataRound1 r ON r.id=g.id WHERE g.id=1''')
    row = c.fetchone()
    if not row:
        raise ValueError('Chưa đọc được trạng thái vòng thi.')
    enabled, resetting, phase, tick, slot, lab, epoch, timing = row
    if resetting or phase == 'recreating':
        raise ValueError('Đang reset hoặc tái tạo cuộc thi; chưa thể khôi phục dịch vụ.')
    if phase not in ('ready', 'preparing', 'preview', 'running', 'checking', 'draining', 'paused', 'finished', 'archived'):
        raise ValueError('Trạng thái vòng thi chưa hỗ trợ khôi phục.')
    profile = competition.profile({'slot': slot, 'lab': lab, 'timing': timing})
    return {'running': bool(enabled), 'phase': phase, 'system_tick': tick,
            'tick': tick - profile.get('tick_offset', 0), 'slot': slot, 'lab': lab,
            'competition_epoch': epoch}


def save_job(value):
    utils.RedisStorage.get().set(JOB_KEY, json.dumps(value), ex=86400)


def ensure_no_recovery():
    """An additive maintenance guard; normal round actions retain their old behavior."""
    if utils.RedisStorage.get().exists(LOCK_KEY):
        abort_with_error('Đang khôi phục dịch vụ. Chờ kết quả trước khi điều khiển vòng.', 409)


def work(body, job):
    redis = utils.RedisStorage.get()
    try:
        with utils.db_cursor() as (conn, c):
            try:
                context = gate(c)
            finally:
                conn.rollback()
        # The restore is allowed to span normal ticks. Only a different contest/
        # lab is rejected; ticker, PUT/CHECK/GET and all other teams keep running.
        expected = job['requested_context']
        if any(context[key] != expected[key] for key in ('competition_epoch', 'slot', 'lab')):
            raise ValueError('Cuộc thi hoặc vòng đã đổi; chọn lại yêu cầu khôi phục.')
        job.update(state='running', started_context=context,
                   message='Đang khôi phục riêng dịch vụ; các đội khác tiếp tục theo lịch chấm.')
        save_job(job)
        result = bridge('POST', 'restore', body, timeout=225)
        job.update(state='done' if result.get('ok') else 'failed', result=result,
                   message='Đã khôi phục code và dịch vụ đã lắng nghe. Chờ checker chấm theo lịch; kết quả SLA đã ghi được giữ nguyên.'
                   if result.get('ok') else 'Khôi phục chưa đạt. Xem kết quả và bản dự phòng của đội.')
    except Exception as exc:
        job.update(state='failed', message=str(exc)[:250])
    finally:
        job['finished_at'] = time.time()
        save_job(job)
        # Only release our dispatch token (an expired/replaced lease is not ours).
        redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0", 1, LOCK_KEY, job['id'])


def recovery_status():
    check_session()
    try:
        data = bridge('GET', 'status')
    except Exception as exc:
        data = {'teams': {}, 'error': str(exc)[:250]}
    job = utils.RedisStorage.get().get(JOB_KEY)
    data['job'] = json.loads(job) if job else None
    if data['job'] and data['job']['state'] in ('queued', 'running') and time.time() - data['job']['started_at'] > 300:
        data['job'].update(state='unknown', message='Tác vụ bị gián đoạn. Kiểm tra nhật ký trên checker trước khi thử lại.')
    data['can_restore'] = False
    try:
        with utils.db_cursor() as (conn, c):
            try:
                data['context'] = gate(c)
                data['can_restore'] = not utils.RedisStorage.get().exists(LOCK_KEY)
            finally:
                conn.rollback()
    except Exception as exc:
        data['blocked_reason'] = str(exc)[:250]
    if not data['can_restore'] and not data.get('blocked_reason'):
        data['blocked_reason'] = 'Đang có tác vụ khôi phục khác. Vòng thi vẫn tiếp tục bình thường.'
    response = jsonify(data)
    response.headers['Cache-Control'] = 'no-store'
    return response


def recovery_restore():
    check_session()
    if request.headers.get('Origin') != request.host_url.rstrip('/'):
        abort_with_error('Invalid origin', 403)
    data = request.get_json(silent=True)
    if (not isinstance(data, dict) or set(data) != {'team', 'group', 'version', 'confirm'}
            or data.get('team') not in TEAMS or data.get('group') not in GROUPS
            or data.get('confirm') != 'RESTORE ' + str(data.get('team'))
            or not isinstance(data.get('version'), str)
            or not re.fullmatch(r'[0-9]{8}T[0-9]{12}Z-[a-f0-9]{12}', data['version'])):
        abort_with_error('Invalid recovery request', 400)
    # No global pause and no wait for active checker jobs. Service downtime is
    # observed naturally by the existing checker; recovery never edits SLA rows.
    try:
        with utils.db_cursor() as (conn, c):
            try:
                context = gate(c)
            finally:
                conn.rollback()
    except Exception as exc:
        abort_with_error(str(exc), 409)
    job = {'id': secrets.token_hex(12), 'team': data['team'], 'group': data['group'],
           'version': data['version'], 'state': 'queued', 'started_at': time.time(),
           'requested_context': context, 'message': 'Đang chuẩn bị khôi phục riêng dịch vụ…'}
    if not utils.RedisStorage.get().set(LOCK_KEY, job['id'], nx=True, ex=300):
        abort_with_error('Đang có tác vụ khôi phục khác.', 409)
    save_job(job)
    body = {k: data[k] for k in ('team', 'group', 'version')}
    body['action'] = 'restore'
    # Gunicorn uses eventlet; cooperative I/O keeps the HTTP worker available.
    import eventlet
    from eventlet import tpool
    eventlet.spawn_n(tpool.execute, work, body, job)
    return jsonify({'job': job}), 202


def recovery_evidence():
    """Private read-only feed for the independent observer; no flags/secrets."""
    try:
        expected = TOKEN_FILE.read_text().strip()
    except OSError:
        abort_with_error('Evidence feed unavailable', 503)
    if not expected or not hmac.compare_digest(request.headers.get('X-Bridge-Token', '').encode(), expected.encode()):
        abort_with_error('Invalid bridge token', 403)
    try:
        after = int(request.args.get('after', '0'))
        if not 0 <= after < 2**63:
            raise ValueError()
    except ValueError:
        abort_with_error('Invalid evidence cursor', 400)
    events = []
    with utils.db_cursor() as (conn, c):
        try:
            c.execute('SELECT enabled_at FROM MekodataAuditCoverage WHERE id=1')
            coverage = c.fetchone()
            source_id = coverage[0].isoformat() if coverage else 'unavailable'
            c.execute('''SELECT e.id,extract(epoch FROM e.occurred_at),e.data,t.ip,k.checker
                         FROM MekodataBattleEvents e
                         JOIN Teams t ON t.id=(e.data->>'team_id')::int
                         JOIN Tasks k ON k.id=(e.data->>'task_id')::int
                         WHERE e.event_type='health_probe' AND e.id>%s
                           AND e.occurred_at>now()-interval '15 minutes'
                         ORDER BY e.id LIMIT 200''', (after,))
            rows = c.fetchall()
        finally:
            conn.rollback()
    next_cursor = after
    ips = {'10.90.0.11': 'team1', '10.90.0.12': 'team2', '10.90.0.13': 'team3'}
    for ident, finished, data, ip, checker in rows:
        next_cursor = max(next_cursor, ident)
        task = checker.rsplit('/', 1)[-1].removesuffix('.py')
        group = 'web' if checker.startswith('/checkers/full_rounds/') else task
        if ip not in ips or group not in GROUPS:
            continue
        try:
            start, duration = float(data['started_at']), float(data['duration_ms'])
            if not math.isfinite(start) or not math.isfinite(duration) or duration < 0:
                continue
            events.append({'id': ident, 'team': ips[ip], 'group': group, 'task': task,
                           'tick': int(data['tick']), 'status': int(data['status']),
                           'started_at': start, 'duration_ms': duration, 'finished_at': float(finished)})
        except (ValueError, KeyError, TypeError):
            continue
    response = jsonify({'events': events, 'next': next_cursor, 'source_now': time.time(), 'source_id': source_id})
    response.headers['Cache-Control'] = 'no-store'
    return response

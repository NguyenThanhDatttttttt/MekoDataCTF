#!/usr/bin/env python3
"""Separate recovery coordinator on checker VM, using dedicated restricted SSH keys."""
import base64
import fcntl
import gzip
import hashlib
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import time

HOME = Path('/var/lib/meko-recovery')
SSH = '/etc/meko-recovery/ssh_config'
TEAMS = {'team1': '10.90.0.11', 'team2': '10.90.0.12', 'team3': '10.90.0.13'}
GROUPS = ('web', 'curveball', 'padding_oracle', 'ecdsa_nonce')


def atomic(path, value):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(value))
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def rpc(team, req, timeout=75):
    if team not in TEAMS:
        raise ValueError('Unknown team')
    p = subprocess.run(['ssh', '-F', SSH, team, 'recovery'], input=json.dumps(req),
                       capture_output=True, text=True, timeout=timeout)
    try:
        result = json.loads(p.stdout)
    except ValueError:
        raise RuntimeError('Management SSH unavailable: ' + team)
    if p.returncode or 'error' in result and req['action'] != 'restore':
        raise RuntimeError(result.get('error', 'Management request failed'))
    return result


def mirror(team):
    status = rpc(team, {'action': 'status'}, 15)
    for group, data in status['groups'].items():
        for meta in data['versions']:
            path = HOME / 'mirror' / team / group / (meta['version'] + '.json.gz')
            if not path.exists():
                if shutil.disk_usage(HOME).free < 512 * 1024 * 1024:
                    raise ValueError('Mirror paused: less than 512 MiB free; existing versions retained')
                blob = base64.b64decode(rpc(team, {'action': 'export', 'group': group, 'version': meta['version']}, 15)['blob'], validate=True)
                snap = json.loads(gzip.decompress(blob))
                if snap['version'] != meta['version'] or snap['group'] != group or snap['digest'] != meta['digest']:
                    raise ValueError('Mirror integrity failed')
                path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                path.write_bytes(blob)
                os.chmod(path, 0o600)
    cursor_path = HOME / 'audit-cursors' / (team + '.json')
    offset = json.loads(cursor_path.read_text())['offset'] if cursor_path.exists() else 0
    batch = rpc(team, {'action': 'audit', 'offset': offset}, 15)
    if batch['next'] > offset:
        path = HOME / 'audit' / team / (str(offset) + '.jsonl')
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.write_bytes(base64.b64decode(batch['blob'], validate=True))
        os.chmod(path, 0o600)
        atomic(cursor_path, {'offset': batch['next']})
    atomic(HOME / 'status' / (team + '.json'), {**status, 'synced_at': time.time()})
    return status


def probe(team, group):
    tasks = ('idor', 'backup', 'jwt', 'sqli', 'upload') if group == 'web' else (group,)
    folder = 'meko-checker' if group == 'web' else 'crypto-checker'
    results = []
    for task in tasks:
        req = {'task': task, 'action': 'check', 'ip': TEAMS[team]}
        # Independent validation only. No PUT/GET, no ForcAD result/score writes.
        p = subprocess.run(['/usr/bin/python3', f'/opt/{folder}/agent.py', '--config', f'/etc/{folder}/config.json'],
                           input=json.dumps(req), capture_output=True, text=True, timeout=20)
        try:
            result = json.loads(p.stdout)
            results.append({'task': task, 'status': result.get('status'), 'public': result.get('public', '')[:200]})
        except ValueError:
            results.append({'task': task, 'status': 110, 'public': 'Recovery verification failed'})
    return results


def recover(team, group, version, validation='readiness'):
    if validation not in ('readiness', 'functional'):
        raise ValueError('Unknown verification mode')
    current = rpc(team, {'action': 'status'})['groups'][group]['versions']
    chosen = next((x for x in current if x['version'] == version), None)
    if chosen is None:
        raise ValueError('Version not in current history')
    result = rpc(team, {'action': 'restore', 'group': group, 'version': version})
    result['validation'] = validation
    if result.get('ok') and validation == 'readiness':
        # Live recovery must not consume SLA checker connections, run extra
        # application checks, or certify UP. The scheduled checker decides UP.
        result.update(verified=False, checks=[], awaiting_scheduled_checker=True)
    if result.get('ok') and validation == 'functional':
        try:
            results = probe(team, group)
        except Exception as exc:
            results = [{'task': group, 'status': 110, 'public': type(exc).__name__}]
        result['checks'] = results
        if all(x['status'] == 101 for x in results):
            try:
                rpc(team, {'action': 'verify', 'group': group, 'version': result['current']})
                result['verified'] = True
            except Exception:
                result['ok'] = False
                result['error'] = 'Code changed while verifying; current code not certified'
        else:
            result['ok'] = False
            result['error'] = 'Functional CHECK failed; reverting to preimage'
            result['revert'] = rpc(team, {'action': 'undo', 'group': group})
    result.update(team=team, group=group, finished_at=time.time())
    atomic(HOME / 'last-restore.json', result)
    with (HOME / 'restore-audit.jsonl').open('a') as fh:
        fh.write(json.dumps(result) + '\n')
    mirror(team)
    return result


def status(team):
    try:
        value = json.loads((HOME / 'status' / (team + '.json')).read_text())
        value['stale'] = time.time() - value.get('synced_at', 0) > 90
        return value
    except FileNotFoundError:
        return {'error': 'Initial snapshot pending', 'groups': {}, 'stale': True}


def observe(req):
    began = time.monotonic()
    events = req.get('events')
    if not isinstance(events, list) or len(events) > 200:
        raise ValueError('Invalid evidence batch')
    for team in TEAMS:
        selected = [e for e in events if isinstance(e, dict) and e.get('team') == team]
        if selected:
            rpc(team, {'action': 'observe', 'source_now': req['source_now'], 'events': selected,
                       'source_id': req.get('source_id'), 'delivery_bound': 120 + time.monotonic()-began}, 30)
            mirror(team)
    return {'ok': True}


def sync_loop():
    while True:
        for team in TEAMS:
            try:
                pending = HOME / 'pending-restore.json'
                if pending.exists() and time.time() - json.loads(pending.read_text())['at'] < 300:
                    time.sleep(.5)
                    continue
                with (HOME / 'manager.lock').open('a') as fh:
                    fcntl.flock(fh, fcntl.LOCK_EX)
                    mirror(team)
            except Exception as exc:
                atomic(HOME / ('sync-error-' + team + '.json'), {'at': time.time(), 'error': str(exc)[:180]})
        time.sleep(15)


def main():
    os.umask(0o077)
    HOME.mkdir(mode=0o700, exist_ok=True)
    if sys.argv[1:] == ['watch']:
        return sync_loop()
    try:
        req = json.loads(sys.stdin.buffer.read(262145))
        action = req.get('action')
        if action == 'status':
            result = {'teams': {team: status(team) for team in TEAMS}, 'last_restore': None}
            if (HOME / 'last-restore.json').exists():
                result['last_restore'] = json.loads((HOME / 'last-restore.json').read_text())
        elif action == 'observe':
            with (HOME / 'manager.lock').open('a') as fh:
                fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
                result = observe(req)
        elif action == 'restore':
            team, group, version = req.get('team'), req.get('group'), req.get('version')
            if team not in TEAMS or group not in GROUPS or not isinstance(version, str):
                raise ValueError('Invalid recovery request')
            pending = HOME / 'pending-restore.json'
            atomic(pending, {'at': time.time(), 'team': team})
            try:
                with (HOME / 'manager.lock').open('a') as fh:
                    deadline = time.monotonic() + 45
                    while True:
                        try:
                            fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
                            break
                        except BlockingIOError:
                            if time.monotonic() >= deadline:
                                raise ValueError('Recovery coordinator busy; retry after current operation')
                            time.sleep(.2)
                    result = recover(team, group, version)
            finally:
                pending.unlink(missing_ok=True)
        else:
            raise ValueError('Unknown action')
        print(json.dumps(result))
    except Exception as exc:
        print(json.dumps({'error': type(exc).__name__ + ': ' + str(exc)[:180]}))
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

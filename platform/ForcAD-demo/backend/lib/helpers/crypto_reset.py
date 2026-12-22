"""Reset Crypto VM state through the existing host SSH collector RPC."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import time
import uuid


RPC_ROOT = Path('/checkers/full_rounds_crypto/rpc')


def _reset_one(root, ip, task, *, web=False):
    identity = uuid.uuid4().hex
    request = root / (identity + '.request.json')
    response = root / (identity + '.response.json')
    temporary = root / (identity + '.tmp')
    payload = {'task': task, 'action': 'reset', 'ip': ip}
    if web:
        payload.update(action='prune', lifecycle={'end_competition': True})
    label = 'Web' if web else 'Crypto'
    temporary.write_text(json.dumps({'id': identity, 'expires': time.time() + 40,
                                     'payload': payload}), encoding='utf-8')
    os.replace(temporary, request)
    try:
        deadline = time.monotonic() + 40
        while time.monotonic() < deadline:
            if response.exists():
                result = json.loads(response.read_text(encoding='utf-8'))
                if result.get('id') != identity or result.get('status') != 101:
                    raise ValueError(f'Không reset được {label} {ip}/{task}: {result.get("public", "unknown error")}')
                return
            time.sleep(0.1)
        raise ValueError(f'Collector không phản hồi khi reset {label} {ip}/{task}')
    finally:
        request.unlink(missing_ok=True)
        response.unlink(missing_ok=True)
        temporary.unlink(missing_ok=True)


def reset_all(profile, root=RPC_ROOT):
    if not root.is_dir():
        raise ValueError('Không tìm thấy RPC collector của Crypto; chưa thể bắt đầu lại tick 0.')
    pairs = [(ip, task) for ip in profile['teams'] for task in profile['tasks']]
    with ThreadPoolExecutor(max_workers=9) as pool:
        results = list(pool.map(lambda pair: _reset_one(root, *pair), pairs))
    return len(results)

def reset_web(profile, root=Path('/checkers/full_rounds/rpc')):
    if not root.is_dir():
        raise ValueError('Không tìm thấy RPC collector của Web.')
    with ThreadPoolExecutor(max_workers=3) as pool:
        return list(pool.map(lambda ip: _reset_one(root, ip, 'sqli', web=True), profile['teams']))

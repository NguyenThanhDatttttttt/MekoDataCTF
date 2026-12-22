"""Read existing ForcAD health evidence and deliver it to the independent history store."""
import json
import os
import subprocess
import time
from urllib.request import Request, urlopen


def loop(bridge):
    path = bridge.LOG_DIR / 'recovery-quality-cursor.json'
    bridge.LOG_DIR.mkdir(parents=True, exist_ok=True)
    try:
        saved = json.loads(path.read_text())
        cursor, source_id = saved.get('cursor', 0), saved.get('source_id')
    except (OSError, ValueError):
        cursor = 0
        source_id = None
    while True:
        try:
            origin = os.environ.get('MEKO_QUALITY_FORCAD_URL', 'http://127.0.0.1:18080').rstrip('/')
            req = Request(origin + '/api/admin/recovery/evidence/?after=' + str(cursor),
                          headers={'X-Bridge-Token': bridge.token()})
            with urlopen(req, timeout=8) as response:
                batch = json.load(response)
            if source_id != batch['source_id']:
                source_id, cursor = batch['source_id'], 0
                continue
            if batch['events']:
                config = bridge.ssh_config(bridge.load_config())
                result = subprocess.run(['ssh', '-F', config, '-o', 'ConnectTimeout=8', '-o', 'BatchMode=yes',
                                         'checker', 'sudo /usr/bin/python3 /usr/local/lib/meko-recovery/manager.py'],
                                        input=json.dumps({'action': 'observe', 'events': batch['events'], 'source_now': batch['source_now'], 'source_id': source_id}),
                                        capture_output=True, text=True, timeout=75, cwd=str(bridge.ROOT))
                data = json.loads(result.stdout)
                if result.returncode or not data.get('ok'):
                    raise RuntimeError('Quality observer deferred; coordinator busy or unavailable')
            cursor = batch['next']
            temp = path.with_suffix('.tmp')
            temp.write_text(json.dumps({'cursor': cursor, 'source_id': source_id, 'last_success': time.time()}))
            temp.replace(path)
        except Exception as exc:
            # Evidence failures never fail checker requests or change scores.
            bridge.log('quality observer: ' + type(exc).__name__)
        time.sleep(20)

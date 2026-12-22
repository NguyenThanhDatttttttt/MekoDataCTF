"""Root deployment program sent over management SSH; never edits team source."""
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import urllib.request


def command(*args):
    result = subprocess.run(args, capture_output=True, text=True, timeout=40)
    if result.returncode:
        raise RuntimeError(' '.join(args) + ': ' + result.stderr[-1200:])
    return result.stdout


def install(path, data, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.isolation-new')
    tmp.write_bytes(data)
    os.chmod(tmp, mode)
    os.chown(tmp, 0, 0)
    os.replace(tmp, path)


def health(port):
    for attempt in range(40):
        try:
            with urllib.request.urlopen('http://127.0.0.1:%s/health' % port, timeout=1) as response:
                assert json.load(response)['status'] == 'ok'
            return
        except Exception:
            if attempt == 39:
                raise
            time.sleep(.25)


def apply(payload):
    source = Path('/opt/meko-boutique/app.py')
    assert not Path('/opt/meko-boutique/worker_pools.py').exists(), 'Protected helper is shadowed'
    source_sha = hashlib.sha256(source.read_bytes()).hexdigest()
    assert source_sha == payload['app_sha256'], 'Team source changed since preflight'
    files = {Path(name): base64.b64decode(data) for name, data in payload['files'].items()}
    stage = Path('/var/lib/mekodatactf-web-isolation-stage')
    stage.mkdir(mode=0o700, exist_ok=True)
    config = stage / 'apache.conf'
    config.write_bytes(files[Path('/etc/apache2/meko-checker.conf')])
    Path('/run/meko-checker-apache').mkdir(mode=0o755, exist_ok=True)
    command('/usr/sbin/apache2', '-t', '-f', str(config))
    backup = Path('/var/backups/mekodatactf/web-isolation-' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()))
    backup.mkdir(mode=0o700, parents=True, exist_ok=False)
    manifest = {}
    for index, path in enumerate(files):
        item = {'exists': path.exists(), 'backup': str(index)}
        if item['exists']:
            info = path.stat()
            item.update(mode=info.st_mode & 0o7777, uid=info.st_uid, gid=info.st_gid)
            shutil.copyfile(path, backup / str(index))
        manifest[str(path)] = item
    (backup / 'manifest.json').write_text(json.dumps(manifest, indent=2))
    try:
        for path, data in files.items():
            install(path, data)
        command('apache2ctl', 'configtest')
        command('systemd-analyze', 'verify', '/etc/systemd/system/meko-boutique-checker.service',
                '/etc/systemd/system/meko-checker-apache.service')
        command('systemctl', 'daemon-reload')
        # Wants + After + PartOf bind the checker process to the team's lifecycle.
        command('systemctl', 'restart', 'meko-boutique.service')
        health(8080)
        health(8081)
        command('systemctl', 'enable', '--now', 'meko-checker-apache.service')
        command('systemctl', 'restart', 'apache2.service')
        health(80)
        pids = {unit: command('systemctl', 'show', unit, '-p', 'MainPID', '--value').strip()
                for unit in ('meko-boutique.service', 'meko-boutique-checker.service',
                             'apache2.service', 'meko-checker-apache.service')}
        assert len(set(pids.values())) == 4 and '0' not in pids.values(), 'Processes were not isolated'
        assert hashlib.sha256(source.read_bytes()).hexdigest() == source_sha
        result = {'ok': True, 'backup': str(backup), 'pids': pids, 'app_sha256': source_sha}
        (backup / 'result.json').write_text(json.dumps(result, indent=2))
        return result
    except BaseException:
        subprocess.run(['systemctl', 'disable', '--now', 'meko-checker-apache.service'], capture_output=True)
        subprocess.run(['systemctl', 'stop', 'meko-boutique-checker.service'], capture_output=True)
        for name, item in manifest.items():
            path = Path(name)
            if item['exists']:
                install(path, (backup / item['backup']).read_bytes(), item['mode'])
                os.chown(path, item['uid'], item['gid'])
            else:
                path.unlink(missing_ok=True)
        subprocess.run(['systemctl', 'daemon-reload'], capture_output=True)
        subprocess.run(['systemctl', 'restart', 'meko-boutique.service'], capture_output=True)
        subprocess.run(['systemctl', 'restart', 'apache2.service'], capture_output=True)
        print(json.dumps({'ok': False, 'rolled_back': True, 'backup': str(backup)}), flush=True)
        raise


if __name__ == '__main__':
    print(json.dumps(apply(json.loads(sys.stdin.read()))))

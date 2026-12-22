"""Deploy independent Web ingress/processes while ForcAD is stopped.

Run from repository root: python ops/web_isolation/deploy.py [--team team1]
Only transport config is updated on checker; no PUT/CHECK/GET code is changed.
"""
import argparse
import base64
import json
from pathlib import Path
import subprocess
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
ARTIFACTS = ROOT / 'artifacts/sla-web-isolation-20261203'
TEMPLATES = ROOT / 'labs/full_rounds/provisioning/templates'
SSH_CONFIG = 'windows/ops/pool146/management-config'
TEAMS = {'team1': '10.90.0.11', 'team2': '10.90.0.12', 'team3': '10.90.0.13'}


def stopped():
    with urllib.request.urlopen('http://127.0.0.1:18080/api/client/tick-status/', timeout=5) as response:
        state = json.load(response)
    if state['phase'] not in ('paused', 'ready', 'finished'):
        raise RuntimeError('Stop the round and let checker drain before deploying')
    return {key: state.get(key) for key in ('phase', 'round', 'tick')}


def ssh(host, program):
    result = subprocess.run(['ssh', '-F', SSH_CONFIG, '-o', 'ConnectTimeout=8', host,
                             'sudo /usr/bin/python3 -'], input=program, text=True,
                            capture_output=True, timeout=115, cwd=ROOT)
    if result.returncode:
        raise RuntimeError(host + ': ' + result.stdout[-1500:] + result.stderr[-2000:])
    return json.loads(result.stdout)


def payload(team):
    info = ssh(team, "import hashlib,json;from pathlib import Path;print(json.dumps({'app_sha256':hashlib.sha256(Path('/opt/meko-boutique/app.py').read_bytes()).hexdigest()}))")
    files = {}
    for template, target in {
        'meko-checker-apache.conf.j2': '/etc/apache2/meko-checker.conf',
        'meko-checker-apache.service.j2': '/etc/systemd/system/meko-checker-apache.service',
        'meko-boutique-checker.service.j2': '/etc/systemd/system/meko-boutique-checker.service',
        'meko-web-player-isolation.conf.j2': '/etc/systemd/system/meko-boutique.service.d/90-web-isolation.conf',
        'meko-player-apache.conf.j2': '/etc/apache2/sites-available/000-meko-boutique.conf',
        'meko-player-apache-limits.conf.j2': '/etc/apache2/conf-enabled/zz-meko-player-isolation.conf',
    }.items():
        data = (TEMPLATES / template).read_text(encoding='utf-8').replace(
            '{{ meko_addresses[inventory_hostname] }}', TEAMS[team]).replace('{{ inventory_hostname }}', team)
        files[target] = base64.b64encode(data.encode()).decode()
    files['/usr/local/lib/meko-checker/worker_pools.py'] = base64.b64encode(
        (ROOT / 'labs/full_rounds/app/worker_pools.py').read_bytes()).decode()
    return dict(info, files=files)


def configure_checker(teams):
    # Preserve all credentials, timeout, and unknown fields; do not print config.
    program = '''import json,shutil,time,os
from pathlib import Path
p=Path('/etc/meko-checker/config.json');data=json.loads(p.read_text())
backup=p.with_name('config.before-web-isolation-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'.json')
shutil.copy2(p,backup);os.chmod(backup,0o600)
for ip in IPS:
 data['teams'][ip]['url']='http://'+ip+':8082'
tmp=p.with_name('config.isolation-new');tmp.write_text(json.dumps(data,indent=2));os.chmod(tmp,0o600);os.replace(tmp,p)
print(json.dumps({'ok':True,'backup':str(backup),'urls':{ip:data['teams'][ip]['url'] for ip in IPS}}))
'''.replace('IPS', repr([TEAMS[team] for team in teams]))
    return ssh('checker', program)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--team', choices=TEAMS, action='append')
    args = parser.parse_args()
    teams = args.team or list(TEAMS)
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    program = (ROOT / 'ops/web_isolation/remote_apply.py').read_text(encoding='utf-8')
    for team in teams:
        print('Preparing ' + team, flush=True)
        state = stopped()
        data = payload(team)
        code = program.split("if __name__ == '__main__':")[0]
        code += '\nprint(json.dumps(apply(' + repr(data) + ')))\n'
        result = ssh(team, code)
        result['round'] = state
        (ARTIFACTS / (team + '-deployment.json')).write_text(json.dumps(result, indent=2))
        print(team + ' ' + json.dumps(result), flush=True)
    stopped()
    result = configure_checker(teams)
    (ARTIFACTS / 'checker-routing.json').write_text(json.dumps(result, indent=2))
    print('checker ' + json.dumps(result), flush=True)


if __name__ == '__main__':
    main()

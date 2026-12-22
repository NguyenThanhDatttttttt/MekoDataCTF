"""Restore the first deployment's Web transport configuration while paused.

Run from repository root: python ops/web_isolation/rollback.py --team team1
Uses the exact backup recorded in artifacts/sla-web-isolation-20261203.
Restores code-serving configuration only, never application data or scores.
"""
import argparse
import json
from deploy import ARTIFACTS, ROOT, TEAMS, ssh, stopped


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--team', choices=TEAMS, action='append', required=True)
    args = parser.parse_args()
    helper = (ROOT / 'ops/web_isolation/remote_apply.py').read_text(encoding='utf-8')
    helper = helper.split("if __name__ == '__main__':")[0]
    for team in args.team:
        stopped()
        backup = json.loads((ARTIFACTS / (team + '-deployment.json')).read_text())['backup']
        program = helper + '''
backup=Path(BACKUP).resolve()
assert backup.parent==Path('/var/backups/mekodatactf') and backup.name.startswith('web-isolation-')
manifest=json.loads((backup/'manifest.json').read_text())
command('systemctl','disable','--now','meko-checker-apache.service')
command('systemctl','stop','meko-boutique.service')
for name,item in manifest.items():
 path=Path(name)
 if item['exists']:
  install(path,(backup/item['backup']).read_bytes(),item['mode']);os.chown(path,item['uid'],item['gid'])
 else:path.unlink(missing_ok=True)
command('systemctl','daemon-reload')
command('systemctl','start','meko-boutique.service');health(8080);health(8081)
command('systemctl','restart','apache2.service');health(80)
print(json.dumps({'ok':True,'backup':str(backup)}))
'''.replace('BACKUP', repr(backup))
        result = ssh(team, program)
        ip = TEAMS[team]
        program = '''
import json,os,time,shutil
from pathlib import Path
p=Path('/etc/meko-checker/config.json');d=json.loads(p.read_text())
saved=p.with_name('config.before-isolation-rollback-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'.json')
shutil.copy2(p,saved);os.chmod(saved,0o600)
d['teams'][IP]['url']='http://'+IP
tmp=p.with_name('config.isolation-new');tmp.write_text(json.dumps(d,indent=2));os.chmod(tmp,0o600);os.replace(tmp,p)
print(json.dumps({'ok':True,'ip':IP,'url':d['teams'][IP]['url']}))
'''.replace('IP', repr(ip))
        result['checker'] = ssh('checker', program)
        (ARTIFACTS / (team + '-rollback.json')).write_text(json.dumps(result, indent=2))
        print(team + ' ' + json.dumps(result))


if __name__ == '__main__':
    main()

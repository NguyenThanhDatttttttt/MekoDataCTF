"""Install only the independent recovery agents. Run from repository root on management PC."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
CONFIG = 'windows/ops/pool146/management-config'
TEAM_IPS = {'team1': '10.90.0.11', 'team2': '10.90.0.12', 'team3': '10.90.0.13'}


def remote(host, program):
    p = subprocess.run(['ssh', '-F', CONFIG, '-o', 'ConnectTimeout=8', host, 'sudo /usr/bin/python3 -'],
                       input=program, capture_output=True, text=True, cwd=ROOT, timeout=100)
    if p.returncode:
        raise RuntimeError(host + ': ' + p.stderr[-600:] + p.stdout[-600:])
    return json.loads(p.stdout)


TEAM_UNIT = '''[Unit]
Description=MekoDataCTF independent source history (no SLA calls)
After=local-fs.target
[Service]
ExecStart=/usr/bin/python3 /usr/local/lib/meko-recovery/team_agent.py watch
Restart=on-failure
RestartSec=5
User=root
UMask=0077
Nice=15
IOSchedulingClass=idle
CPUQuota=5%
MemoryMax=96M
TasksMax=16
ProtectSystem=strict
ReadWritePaths=/var/lib/meko-recovery
InaccessiblePaths=-/var/lib/meko-boutique -/var/lib/meko-crypto -/etc/meko-boutique -/etc/meko-crypto
ProtectHome=true
PrivateTmp=true
NoNewPrivileges=true
RestrictAddressFamilies=AF_UNIX
[Install]
WantedBy=multi-user.target
'''
MANAGER_UNIT = '''[Unit]
Description=MekoDataCTF independent code mirror
After=network-online.target
Wants=network-online.target
[Service]
ExecStart=/usr/bin/python3 /usr/local/lib/meko-recovery/manager.py watch
Restart=on-failure
RestartSec=5
User=root
UMask=0077
Nice=15
IOSchedulingClass=idle
CPUQuota=10%
MemoryMax=128M
TasksMax=24
ProtectSystem=strict
ReadWritePaths=/var/lib/meko-recovery
ProtectHome=true
PrivateTmp=true
NoNewPrivileges=true
RestrictAddressFamilies=AF_UNIX AF_INET
[Install]
WantedBy=multi-user.target
'''


def install_program(files, unit):
    encoded = {name: base64.b64encode(data).decode() for name, data in files.items()}
    return '''import base64,json,os,subprocess
from pathlib import Path
os.umask(0o077)
for folder in ['/usr/local/lib/meko-recovery','/var/lib/meko-recovery','/etc/meko-recovery']:
 Path(folder).mkdir(parents=True,exist_ok=True)
 os.chmod(folder,0o700 if folder != '/usr/local/lib/meko-recovery' else 0o755)
files=json.loads(%r)
for name,data in files.items():
 p=Path(name);p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(base64.b64decode(data));os.chmod(p,0o644 if name.endswith(('.service','.conf')) else 0o700)
subprocess.run(['systemctl','daemon-reload'],check=True)
subprocess.run(['systemctl','enable',%r],check=True,capture_output=True)
subprocess.run(['systemctl','restart',%r],check=True)
''' % (json.dumps(encoded), unit, unit)


def main():
    # Key is generated on checker and never copied back to the management PC.
    key = remote('checker', '''import os,subprocess,json
from pathlib import Path
p=Path('/etc/meko-recovery');p.mkdir(mode=0o700,exist_ok=True);os.chmod(p,0o700)
if not (p/'id_ed25519').exists():
 subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-C','mekodata-recovery-only','-f',str(p/'id_ed25519')],check=True)
print(json.dumps({'public':(p/'id_ed25519.pub').read_text().strip()}))
''')['public']
    def install_team(team):
        files = {
            '/usr/local/lib/meko-recovery/team_agent.py': (ROOT/'ops/recovery/team_agent.py').read_bytes(),
            '/usr/local/lib/meko-recovery/quality.py': (ROOT/'ops/recovery/quality.py').read_bytes(),
            '/etc/systemd/system/meko-code-history.service': TEAM_UNIT.encode(),
        }
        groups = {'web':'meko-boutique.service', 'curveball':'meko-crypto@curveball.service',
                  'padding_oracle':'meko-crypto@padding_oracle.service','ecdsa_nonce':'meko-crypto@ecdsa_nonce.service'}
        for group, unit in groups.items():
            files['/etc/systemd/system/'+unit+'.d/80-recovery-quality.conf'] = (
                '[Service]\nReadWritePaths=/var/lib/meko-recovery\n'
                'ExecStartPre=-+/usr/bin/python3 /usr/local/lib/meko-recovery/team_agent.py activation '+group+'\n').encode()
        code = install_program(files, 'meko-code-history.service')
        # Existing management keys are retained. Only the new key has a forced command.
        line = 'from="10.90.0.30",restrict,command="sudo /usr/bin/python3 /usr/local/lib/meko-recovery/team_agent.py rpc" ' + key
        code += '''
p=Path('/home/debian/.ssh/authorized_keys')
text=p.read_text();lines=[x for x in text.splitlines() if 'mekodata-recovery-only' not in x]
p.write_text('\\n'.join(lines+[%r])+'\\n');os.chmod(p,0o600)
print(json.dumps({'team':%r,'hostkey':Path('/etc/ssh/ssh_host_ed25519_key.pub').read_text().strip(),
 'history':subprocess.run(['systemctl','is-active','meko-code-history'],capture_output=True,text=True).stdout.strip()}))
''' % (line, team)
        return remote(team, code)
    with ThreadPoolExecutor(max_workers=3) as pool:
        teams = list(pool.map(install_team, TEAM_IPS))
    ssh_config = 'Host *\n User debian\n IdentityFile /etc/meko-recovery/id_ed25519\n IdentitiesOnly yes\n BatchMode yes\n StrictHostKeyChecking yes\n UserKnownHostsFile /etc/meko-recovery/known_hosts\n ConnectTimeout 5\n ServerAliveInterval 5\n ServerAliveCountMax 2\n BindAddress 10.90.0.30\n'
    for team, ip in TEAM_IPS.items():
        ssh_config += f'Host {team}\n HostName {ip}\n'
    known_hosts = ''.join(TEAM_IPS[t['team']] + ' ' + t['hostkey'] + '\n' for t in teams)
    code = install_program({
        '/usr/local/lib/meko-recovery/manager.py': (ROOT/'ops/recovery/manager.py').read_bytes(),
        '/etc/meko-recovery/ssh_config': ssh_config.encode(),
        '/etc/meko-recovery/known_hosts': known_hosts.encode(),
        '/etc/systemd/system/meko-recovery-mirror.service': MANAGER_UNIT.encode(),
    }, 'meko-recovery-mirror.service')
    code += "print(json.dumps({'mirror':subprocess.run(['systemctl','is-active','meko-recovery-mirror'],capture_output=True,text=True).stdout.strip()}))"
    result = remote('checker', code)
    print(json.dumps({'teams': [{k: v for k, v in t.items() if k != 'hostkey'} for t in teams], 'checker': result}))


if __name__ == '__main__':
    main()

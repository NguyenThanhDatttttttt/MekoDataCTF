"""Allowlisted management transport, separate from the SLA/checker RPC transport."""
import json
import re
import subprocess


def call(bridge, req):
    if not isinstance(req, dict):
        raise ValueError('Invalid recovery request')
    action = req.get('action')
    if action == 'status' and set(req) == {'action'}:
        timeout = 20
    elif (action == 'restore' and set(req) == {'action', 'team', 'group', 'version'}
          and req['team'] in ('team1', 'team2', 'team3')
          and req['group'] in ('web', 'curveball', 'padding_oracle', 'ecdsa_nonce')
          and isinstance(req['version'], str)
          and re.fullmatch(r'[0-9]{8}T[0-9]{12}Z-[a-f0-9]{12}', req['version'])):
        timeout = 210
    else:
        raise ValueError('Invalid recovery request')
    config = bridge.ssh_config(bridge.load_config())
    # Host config/command fixed server-side. No caller-controlled shell arguments.
    proc = subprocess.run(['ssh', '-F', config, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
                           'checker', 'sudo /usr/bin/python3 /usr/local/lib/meko-recovery/manager.py'],
                          input=json.dumps(req), capture_output=True, text=True, timeout=timeout,
                          cwd=str(bridge.ROOT))
    try:
        result = json.loads(proc.stdout)
    except ValueError:
        raise RuntimeError('Không kết nối được bộ khôi phục qua SSH quản trị.')
    return result

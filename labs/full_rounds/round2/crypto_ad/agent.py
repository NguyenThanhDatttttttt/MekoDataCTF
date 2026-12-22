"""ForcAD check/put/get agent. Installed only on the trusted checker VM."""
import argparse
import hashlib
import json
from pathlib import Path
import secrets
import sys

from protocol import Client, SERVICES, G, unpack_point, verify, certificate_message

UP, CORRUPT, MUMBLE, DOWN, CHECK_FAILED = 101, 102, 103, 104, 110


def functional(client, task, call=None):
    call = call or client.call
    info = call(op='info')
    if not info.get('ok') or info.get('service') != task:
        raise ValueError('wrong service')
    nonce = secrets.token_hex(12)
    if task == 'curveball':
        ca = call(op='ca')
        sample = call(op='sample', record=nonce)
        public = unpack_point(ca['Q'])
        if not verify(certificate_message(nonce, 'guest'), sample['signature'], public, G):
            raise ValueError('invalid guest certificate')
        denied = call(op='read', G=ca['G'], role='guest', record=nonce,
                             signature=sample['signature'])
        if denied.get('error') != 'forbidden':
            raise ValueError('guest access broken')
    elif task == 'padding_oracle':
        encrypted = call(op='encrypt', record=nonce, message=nonce)
        result = call(op='decrypt', record=nonce, ciphertext=encrypted['ciphertext'],
                             tag=encrypted.get('tag', ''))
        if not result.get('ok'):
            raise ValueError('valid document rejected')
        invalid = call(op='decrypt', record=nonce, ciphertext='00', tag='')
        if invalid.get('ok'):
            raise ValueError('invalid ciphertext accepted')
    else:
        public = unpack_point(call(op='pubkey')['Q'])
        for suffix in ('one', 'two'):
            message = nonce + suffix
            signature = call(op='sign', message=message)['signature']
            if not verify(message, signature, public):
                raise ValueError('invalid signature')


def run(payload, config):
    task, action, ip = (payload.get(k) for k in ('task', 'action', 'ip'))
    if task not in SERVICES or action not in ('check', 'put', 'get', 'reset', 'prune') or ip not in config['teams']:
        return {'status': CHECK_FAILED, 'public': 'Invalid checker request', 'private': ''}
    team = config['teams'][ip]
    port = team.get('ports', SERVICES)[task]
    stage = 'connect'
    def call(**request):
        nonlocal stage
        stage = request['op']
        return client.call(**request)
    try:
        with Client(team.get('host', ip), port, timeout=config.get('timeout', 4)) as client:
            if action in ('reset', 'prune'):
                arguments = {'before_tick': int(payload['before_tick'])} if action == 'prune' else {}
                result = call(op=action, token=team['token'], **arguments)
                if not result.get('ok'):
                    raise ValueError('maintenance rejected')
                return {'status': UP, 'public': 'Crypto maintenance complete', 'private': ''}
            if action == 'check':
                functional(client, task, call)
                return {'status': UP, 'public': 'Crypto service UP', 'private': ''}
            if action == 'put':
                # Same seed always produces the same record: PUT retries are idempotent.
                record = hashlib.sha256(payload['key'].encode()).hexdigest()[:24]
                seed = json.loads(payload['key']) if payload['key'].startswith('{') else {}
                result = call(op='put', token=team['token'], record=record,
                                     flag=payload['flag'], tick=int(seed.get('tick', 0)),
                                     epoch=int(seed.get('epoch', 0)))
                if not result.get('ok'):
                    if result.get('error') == 'stale_epoch':
                        return {'status': MUMBLE, 'public': 'Service rejected an earlier competition', 'private': ''}
                    if result.get('error') == 'stale_tick':
                        return {'status': MUMBLE, 'public': 'Service rejected an earlier tick', 'private': ''}
                    raise ValueError('flag placement rejected')
                locator = json.dumps({'record': record}, separators=(',', ':'))
            else:
                record = json.loads(payload['locator'])['record']
                locator = ''
            result = call(op='get', token=team['token'], record=record)
            if result.get('flag') != payload['flag']:
                return {'status': CORRUPT, 'public': 'Stored flag unavailable', 'private': ''}
            return {'status': UP, 'public': json.dumps({'record': record}) if action == 'put' else 'Flag intact',
                    'private': locator}
    except OSError as exc:
        return {'status': DOWN, 'public': f'Crypto service unreachable ({stage}: {type(exc).__name__})', 'private': ''}
    except (ValueError, KeyError, TypeError, AssertionError) as exc:
        safe_details = ('invalid line-JSON response', 'invalid response', 'wrong service',
                        'valid document rejected', 'invalid ciphertext accepted')
        detail = str(exc) if type(exc) is ValueError and str(exc) in safe_details else type(exc).__name__
        return {'status': MUMBLE, 'public': f'Invalid crypto response ({stage}: {detail})', 'private': ''}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', required=True)
    args = parser.parse_args()
    try:
        config = json.loads(Path(args.config).read_text())
        payload = json.loads(sys.stdin.buffer.read(65537))
        result = run(payload, config)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        result = {'status': CHECK_FAILED, 'public': 'Crypto checker configuration unavailable', 'private': ''}
    print(json.dumps(result))


if __name__ == '__main__':
    main()

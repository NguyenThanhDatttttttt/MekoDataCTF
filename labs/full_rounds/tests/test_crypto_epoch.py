"""A new competition may start at a lower tick on an existing Crypto VM."""
import os
from pathlib import Path
import sys
import tempfile
import unittest

source = os.environ.get('MEKO_CRYPTO_RUNTIME')
if source:
    sys.path[:0] = [source, '/opt/meko-crypto']
else:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'round2' / 'crypto_ad'))

from protocol import SERVICES
from service import Service


class CryptoEpochTests(unittest.TestCase):
    def test_new_epoch_accepts_lower_tick_and_rejects_old_epoch(self):
        with tempfile.TemporaryDirectory() as data_dir:
            for task in SERVICES:
                config = {'data_dir': data_dir, 'admin_token': 'fixture'}
                service = Service(task, config)
                old = {'op': 'put', 'token': 'fixture', 'record': 'a' * 24,
                       'flag': 'MekoDataCTF{' + 'a' * 32 + '}', 'tick': 14, 'epoch': 100}
                new = {'op': 'put', 'token': 'fixture', 'record': 'b' * 24,
                       'flag': 'MekoDataCTF{' + 'b' * 32 + '}', 'tick': 11, 'epoch': 101}
                self.assertTrue(service.handle(old)['ok'])
                self.assertTrue(service.handle(new)['ok'])
                self.assertEqual(service.handle(old)['error'], 'stale_epoch')
                restarted = Service(task, config)
                self.assertEqual(restarted.handle({'op': 'get', 'token': 'fixture',
                                                   'record': new['record']})['flag'], new['flag'])


if __name__ == '__main__':
    unittest.main()

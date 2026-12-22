import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from lib.helpers.crypto_reset import reset_all


class CryptoResetTests(unittest.TestCase):
    def test_reset_reaches_every_team_and_service(self):
        profile = {'teams': {'10.90.0.11': 'team1', '10.90.0.12': 'team2'},
                   'tasks': ('curveball', 'ecdsa_nonce')}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            seen = set()

            def collector():
                deadline = time.monotonic() + 5
                while len(seen) < 4 and time.monotonic() < deadline:
                    for request in root.glob('*.request.json'):
                        data = json.loads(request.read_text(encoding='utf-8'))
                        identity = data['id']
                        if identity in seen:
                            continue
                        seen.add(identity)
                        self.assertEqual(data['payload']['action'], 'reset')
                        (root / (identity + '.response.json')).write_text(
                            json.dumps({'id': identity, 'status': 101}), encoding='utf-8')
                    time.sleep(0.01)

            thread = threading.Thread(target=collector)
            thread.start()
            self.assertEqual(reset_all(profile, root), 4)
            thread.join(timeout=5)
            self.assertEqual(len(seen), 4)
            self.assertFalse(list(root.glob('*.request.json')))


if __name__ == '__main__':
    unittest.main()

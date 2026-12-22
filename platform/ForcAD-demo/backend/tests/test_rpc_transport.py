"""Filesystem fault injection, without SSH, real flags, or competition writes."""
import contextlib
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[2] / 'checkers' / '_shared' / 'forcad_rpc.py'
spec = importlib.util.spec_from_file_location('rpc_transport_under_test', SOURCE)
rpc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rpc)


class TransportTests(unittest.TestCase):
    payload = {'task': 'sqli', 'action': 'check', 'ip': '10.90.0.11'}

    def collector(self, status=101, invalid=False):
        original = os.replace

        def publish(src, dst):
            original(src, dst)
            identity = dst.name.split('.')[0]
            dst.with_name(identity + '.response.json').write_text(
                '{bad json with FAKE_SECRET' if invalid else json.dumps(
                    {'id': identity, 'status': status, 'public': 'test verdict', 'private': ''}),
                encoding='utf-8')
        return publish

    def test_valid_up_and_down_preserved(self):
        for status in (101, 102, 103, 104, 110):
            with tempfile.TemporaryDirectory() as folder, patch.object(rpc.os, 'replace', self.collector(status)):
                self.assertEqual(rpc.rpc(self.payload, root=Path(folder))['status'], status)
                self.assertEqual(list(Path(folder).iterdir()), [])

    def test_transient_read_lock_retried(self):
        original = Path.read_text
        denied = []

        def read(path, *args, **kwargs):
            if path.name.endswith('.response.json') and not denied:
                denied.append(True)
                raise PermissionError(13, 'temporary lock')
            return original(path, *args, **kwargs)
        with tempfile.TemporaryDirectory() as folder, patch.object(rpc.os, 'replace', self.collector()), \
                patch.object(Path, 'read_text', read), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(rpc.rpc(self.payload, root=Path(folder))['status'], 101)
            self.assertEqual(len(denied), 1)

    def test_cleanup_error_does_not_override_verdict(self):
        with tempfile.TemporaryDirectory() as folder:
            with patch.object(rpc.os, 'replace', self.collector()), \
                    patch.object(Path, 'unlink', side_effect=PermissionError(13, 'locked')), \
                    contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(rpc.rpc(self.payload, root=Path(folder))['status'], 101)

    def test_invalid_json_fails_without_leaking_payload(self):
        log = io.StringIO()
        with tempfile.TemporaryDirectory() as folder, patch.object(rpc.os, 'replace', self.collector(invalid=True)), \
                contextlib.redirect_stderr(log):
            with self.assertRaises(ValueError):
                rpc.rpc(self.payload, root=Path(folder))
        self.assertIn('decode_response', log.getvalue())
        self.assertNotIn('FAKE_SECRET', log.getvalue())

    def test_invalid_identity_not_accepted(self):
        publisher = self.collector()

        def wrong_identity(src, dst):
            publisher(src, dst)
            dst.with_name(dst.name.replace('.request.', '.response.')).write_text(
                json.dumps({'id': 'wrong', 'status': 101}), encoding='utf-8')
        with tempfile.TemporaryDirectory() as folder, patch.object(rpc.os, 'replace', wrong_identity), \
                contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(ValueError):
                rpc.rpc(self.payload, root=Path(folder))

    def test_retry_is_bounded(self):
        operation = unittest.mock.Mock(side_effect=PermissionError(13, 'locked'))
        with patch.object(rpc.time, 'sleep'), contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(PermissionError):
                rpc.file_operation(operation, 'test', 'id', self.payload, rpc.time.monotonic() + 10)
        self.assertEqual(operation.call_count, 5)

    def test_parallel_request_identities_are_isolated(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(rpc.os, 'replace', self.collector()):
            with ThreadPoolExecutor(max_workers=8) as pool:
                results = list(pool.map(lambda _: rpc.rpc(self.payload, root=Path(folder)), range(24)))
            self.assertEqual(len({r['id'] for r in results}), 24)
            self.assertTrue(all(r['status'] == 101 for r in results))
            self.assertEqual(list(Path(folder).iterdir()), [])


if __name__ == '__main__':
    unittest.main()

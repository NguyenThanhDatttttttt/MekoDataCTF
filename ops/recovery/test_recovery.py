"""Meaningful restore/integrity tests on Linux; isolated temp directories, no real services."""
import base64
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


def module(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + '.py'))
    obj = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj


agent, manager = module('team_agent'), module('manager')


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        agent.STORE = self.base / 'history'
        self.code = self.base / 'code'
        self.code.mkdir()
        self.data = self.base / 'flag-database'
        self.data.write_bytes(b'flag-data-and-tokens-must-not-change')
        agent.GROUPS = {'web': (str(self.code), ['fake.service'], [8080])}
        self.path = self.code / 'app.py'
        self.path.write_text('def serve_pools(): pass\nPATCHED = True\n')
        self.mocks = [patch.object(agent, 'service_state', return_value={'fake.service': {'ActiveState': 'active'}}),
                      patch.object(agent, 'systemctl'), patch.object(agent, 'ready', return_value=True)]
        for m in self.mocks:
            m.start()
            self.addCleanup(m.stop)
        agent.init()

    def test_restore_preserves_patch_and_runtime_data(self):
        saved = agent.capture('web')
        self.path.write_text('broken syntax !!!\n')
        broken = agent.capture('web')
        result = agent.restore('web', saved['version'])
        self.assertTrue(result['ok'])
        self.assertIn('PATCHED = True', self.path.read_text())
        self.assertEqual(result['previous'], broken['version'])
        self.assertEqual(self.data.read_bytes(), b'flag-data-and-tokens-must-not-change')
        self.assertTrue((agent.STORE/'web'/(broken['version']+'.json.gz')).exists())

    def test_observed_active_code_is_not_automatically_verified(self):
        self.assertIsNone(agent.capture('web')['verified_at'])

    def test_reject_broken_target_before_restart(self):
        self.path.write_text('syntax !!!')
        broken = agent.capture('web')
        with self.assertRaises(SyntaxError):
            agent.restore('web', broken['version'])
        agent.systemctl.assert_not_called()

    def test_restore_deleted_main(self):
        good = agent.capture('web')
        self.path.unlink()
        missing = agent.capture('web')
        self.assertTrue(agent.restore('web', good['version'])['ok'])
        self.assertTrue(self.path.exists())
        self.assertEqual(agent.load('web', missing['version'])['files'], {})

    def test_restore_removes_new_code_files_and_rejects_symlinks(self):
        good = agent.capture('web')
        extra = self.code/'extra.py'
        extra.write_text('x=1')
        self.assertTrue(agent.restore('web', good['version'])['ok'])
        self.assertFalse(extra.exists())
        self.path.unlink()
        self.path.symlink_to(self.data)
        with self.assertRaises(OSError):
            agent.capture('web')
        self.assertEqual(self.data.read_bytes(), b'flag-data-and-tokens-must-not-change')

    def test_untrusted_archive_paths_are_rejected(self):
        files = agent.read_files('web')
        files['../outside.py'] = files['app.py']
        with self.assertRaises(ValueError):
            agent.validate_files('web', files)

    def test_failed_start_reverts_even_when_preimage_has_bad_syntax(self):
        good = agent.capture('web')
        self.path.write_text('broken !!!')
        agent.capture('web')
        agent.ready.return_value = False
        with patch.object(agent.time, 'sleep'):
            result = agent.restore('web', good['version'])
        self.assertFalse(result['ok'])
        self.assertTrue(result['preimage_restored'])
        self.assertEqual(self.path.read_text(), 'broken !!!')

    def test_changed_code_cannot_be_certified_by_old_success(self):
        saved = agent.capture('web')
        self.path.write_text('def serve_pools(): pass\nPATCHED=False')
        with self.assertRaises(ValueError):
            agent.mark('web', saved['version'])

    def test_functional_check_failure_uses_undo(self):
        manager.HOME = self.base/'central'
        manager.HOME.mkdir()
        calls = []
        def fake_rpc(team, req, *args):
            calls.append(req['action'])
            if req['action'] == 'status':
                return {'groups': {'web': {'versions': [{'version': 'v1'}]}}}
            if req['action'] == 'restore':
                return {'ok': True, 'current': 'v2', 'previous': 'v0'}
            return {'source_reverted': True}
        with patch.object(manager, 'rpc', side_effect=fake_rpc), patch.object(manager, 'mirror'), patch.object(manager, 'probe', return_value=[{'status': 103}]):
            result = manager.recover('team1', 'web', 'v1', validation='functional')
        self.assertFalse(result['ok'])
        self.assertIn('undo', calls)
        self.assertNotIn('verify', calls)

    def test_live_restore_never_runs_extra_checker_or_certifies_up(self):
        manager.HOME = self.base/'central'
        manager.HOME.mkdir()
        calls = []
        def fake_rpc(team, req, *args):
            calls.append((team, req))
            if req['action'] == 'status':
                return {'groups': {'web': {'versions': [{'version': 'v1'}]}}}
            return {'ok': True, 'current': 'v2', 'previous': 'v0'}
        with patch.object(manager, 'rpc', side_effect=fake_rpc), patch.object(manager, 'mirror'), patch.object(manager, 'probe') as probe:
            result = manager.recover('team2', 'web', 'v1')
        probe.assert_not_called()
        self.assertTrue(result['ok'])
        self.assertTrue(result['awaiting_scheduled_checker'])
        self.assertFalse(result['verified'])
        self.assertEqual(result['checks'], [])
        self.assertEqual(result['validation'], 'readiness')
        self.assertTrue(all(team == 'team2' for team, _ in calls))
        self.assertEqual([req['action'] for _, req in calls], ['status', 'restore'])


if __name__ == '__main__':
    unittest.main(verbosity=2)

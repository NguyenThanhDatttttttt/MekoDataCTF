from contextlib import contextmanager
import json
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from lib.models import Flag, TaskStatus
from lib.storage import battle_log, competition


class CryptoPlacementTests(TestCase):
    def test_retry_upgrades_incomplete_placement_without_replacing_flag(self):
        team = SimpleNamespace(id=3)
        task = SimpleNamespace(id=8, name='Curveball')
        profile = competition.lab_profile.get('full_rounds_crypto')
        flag = Flag.generate('C', team.id, task.id, 14, template=profile['flag_template'])
        flag.private_flag_data = json.dumps({'seed': 'fixture', 'tick': 14})
        flag.vuln_number = 1
        conn, cursor = Mock(), Mock()
        cursor.fetchone.return_value = (flag.to_json(), None)
        reason = 'Service rejected an earlier competition'
        verdict = SimpleNamespace(status=TaskStatus.MUMBLE, public_message=reason)
        lifecycle = {'lab': 'full_rounds_crypto', 'competition_epoch': 1795400000000000000}

        @contextmanager
        def db_cursor():
            yield conn, cursor

        with patch.object(competition, 'state', return_value=lifecycle), \
                patch.object(competition.utils, 'db_cursor', db_cursor), \
                patch('lib.storage.round_control.get_enabled', return_value=True), \
                patch.object(competition, 'CheckerRunner') as runner, \
                patch.object(battle_log, 'append') as append:
            runner.return_value.put.return_value = verdict
            self.assertFalse(competition.put_flag((team, task, 14)))

        forwarded = runner.call_args.kwargs['flag']
        self.assertEqual(forwarded.flag, flag.flag)
        self.assertEqual(json.loads(forwarded.private_flag_data),
                         {'seed': 'fixture', 'tick': 14, 'epoch': 1795400000000000000})
        update, params = cursor.execute.call_args.args
        self.assertIn('UPDATE MekodataPlacements SET seed=', update)
        self.assertEqual(params, (forwarded.to_json(), 3, 8, 14))
        self.assertEqual(append.call_args.args[1]['reason'], reason)

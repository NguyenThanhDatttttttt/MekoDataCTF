"""Run inside a backend container: python -m unittest discover -s /app/tests -v."""
from copy import deepcopy
import importlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from flask import Flask
from lib.storage import battle_log


def fixture():
    return {
        'Teams': [{'id': i, 'name': f'team{i}', 'ip': f'10.90.0.{i}', 'token': 'SECRET_TOKEN'}
                  for i in (1, 2, 3)],
        'Tasks': [{'id': 7, 'name': 'idor', 'checker': 'full_rounds/idor.py'}],
        'Flags': [{'id': 42, 'team_id': 3, 'task_id': 7, 'round': 2, 'flag': 'SECRET_FLAG',
                   'private_flag_data': 'SECRET_PRIVATE'}],
        'StolenFlags': [
            {'flag_id': 42, 'attacker_id': 2, 'submit_time': '2026-11-16T08:00:01Z'},
            {'flag_id': 42, 'attacker_id': 1, 'submit_time': '2026-11-16T08:00:00Z'}],
        'TeamTasksLog': [{'team_id': 1, 'public_message': 'UP', 'private_message': 'SECRET_PRIVATE',
                          'command': 'SECRET_COMMAND'}],
        'MekodataRound1': [{'phase': 'finished', 'tick': 2}],
    }


class ReportTests(unittest.TestCase):
    def test_chronology_identity_timezone_and_secrets(self):
        data = fixture()
        original = deepcopy(data)
        report = battle_log.build_report(data)
        self.assertEqual(data, original)
        self.assertEqual([r['attacker']['id'] for r in report['captures']], [1, 2])
        self.assertEqual([r['first_accepted_for_flag'] for r in report['captures']], [True, False])
        self.assertEqual(report['captures'][0]['victim']['id'], 3)
        self.assertEqual(report['captures'][0]['submitted_at_vietnam'], '2026-11-16T15:00:00+07:00')
        self.assertNotIn('SECRET_', json.dumps(report))
        self.assertFalse(report['coverage']['submission_events_available'])

    def test_all_events_exported_and_old_archives_supported(self):
        data = fixture()
        data['MekodataBattleEvents'] = [dict(id=i, event_type='flag_submission_request', data={})
                                       for i in range(125)]
        report = battle_log.build_report(data, 'saved-id')
        self.assertEqual(len(report['events']), 125)
        self.assertEqual(report['summary']['request_events'], 125)
        self.assertEqual(report['archive_id'], 'saved-id')


class AuditPersistenceTests(unittest.TestCase):
    """Real PostgreSQL writes are confined to session-local temporary tables."""
    def setUp(self):
        import psycopg2
        from lib import config
        from lib.storage import utils
        self.conn = psycopg2.connect(**config.get_db_config().model_dump())
        with self.conn.cursor() as cursor:
            cursor.execute(battle_log.SCHEMA.split('CREATE INDEX')[0].replace(
                'CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE'))
            cursor.execute('CREATE TEMP TABLE Flags(flag TEXT,id INT,team_id INT,task_id INT,round INT)')
            cursor.execute("INSERT INTO Flags VALUES('SECRET_FLAG',42,3,7,2)")
        self.conn.commit()
        fake_pool = SimpleNamespace(getconn=lambda: self.conn, putconn=lambda conn: None)
        patch.object(utils.DBPool, 'get', return_value=fake_pool).start()
        self.addCleanup(patch.stopall)
        self.addCleanup(self.conn.close)

    def test_outcomes_identity_points_and_fingerprint_are_persisted(self):
        result = SimpleNamespace(submit_ok=False, message='Flag already stolen', victim_id=0,
                                 task_id=0, attacker_delta=0, victim_delta=0)
        battle_log.request_event({'team_id': 1, 'processed_at': ['2026-11-16T08:00:00Z']},
                                 ['SECRET_FLAG'], [result], 200)
        with self.conn.cursor() as cursor:
            cursor.execute('SELECT data FROM MekodataBattleEvents')
            event = cursor.fetchone()[0]
        row = event['results'][0]
        self.assertEqual((row['flag_id'], row['victim_id'], row['task_id']), (42, 3, 7))
        self.assertFalse(row['accepted'])
        self.assertEqual(row['processed_at'], '2026-11-16T08:00:00Z')
        self.assertEqual(len(row['flag_sha256']), 64)
        self.assertNotIn('SECRET_FLAG', json.dumps(event))

    def test_audit_outage_does_not_change_judge_result(self):
        from lib.storage import utils
        with patch.object(utils, 'db_cursor', side_effect=RuntimeError('audit unavailable')):
            with self.assertLogs(battle_log.logger, level='ERROR'):
                battle_log.append('test_outage', {})


class ReceiverTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(Path('/app/services/http_receiver')))
        with patch('lib.flags.Judge'):
            cls.views = importlib.import_module('services.http_receiver.views')
        cls.app = Flask('battle_receiver_test')
        cls.app.register_blueprint(cls.views.receiver_bp, url_prefix='/flags')

    def setUp(self):
        self.audit = patch.object(battle_log, 'request_event').start()
        self.team = patch.object(self.views.storage.teams, 'get_team_id_by_token', return_value=1).start()
        patch.object(self.views.storage.game, 'get_real_round', return_value=2).start()
        patch.object(self.views.storage.teams, 'get_teams', return_value=[]).start()
        patch.object(self.views.storage.tasks, 'get_tasks', return_value=[]).start()
        self.judge = patch.object(self.views.judge, 'process').start()
        self.addCleanup(patch.stopall)
        self.client = self.app.test_client()

    def result(self, ok=True):
        return SimpleNamespace(attacker_id=1, victim_id=3, task_id=7, submit_ok=ok,
                               message='Flag accepted!' if ok else 'Flag already stolen',
                               attacker_delta=2 if ok else 0, victim_delta=0)

    def test_accepted_and_duplicate_recorded_without_changing_response(self):
        self.judge.side_effect = [self.result(), self.result(False)]
        response = self.client.put('/flags/', json=['flagA', 'flagA'], headers={'X-Team-Token': 'secret'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json), 2)
        meta, flags, results, status, error = self.audit.call_args.args
        self.assertEqual(len(results), 2)
        self.assertEqual([r.submit_ok for r in results], [True, False])
        self.assertEqual(len(meta['processed_at']), 2)
        self.assertNotIn('secret', json.dumps(meta))

    def test_bad_token_and_bad_json_and_oversized_batch_audited(self):
        self.team.return_value = None
        self.assertEqual(self.client.put('/flags/', json=['flag']).status_code, 400)
        self.assertEqual(self.audit.call_args.args[0]['team_id'], None)
        self.team.return_value = 1
        self.assertEqual(self.client.put('/flags/', data='{bad', content_type='application/json').status_code, 400)
        self.assertEqual(self.audit.call_args.args[3], 400)
        self.assertEqual(self.client.put('/flags/', json=['flag'] * 101).status_code, 400)
        self.assertEqual(self.audit.call_args.args[0]['submitted_count'], 101)
        self.judge.assert_not_called()

    def test_partial_failure_keeps_completed_result(self):
        self.judge.side_effect = [self.result(), RuntimeError('test failure')]
        with self.assertLogs(self.app.logger, level='ERROR'):
            response = self.client.put('/flags/', json=['one', 'two'])
        self.assertEqual(response.status_code, 500)
        self.assertEqual(len(self.audit.call_args.args[2]), 1)


class DownloadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.views = importlib.import_module('services.admin.viewsets.round_control')
        cls.app = Flask('battle_download_test')
        cls.app.add_url_rule('/report/', view_func=cls.views.battle_report_download)
        cls.app.add_url_rule('/archive/<archive_id>/', view_func=cls.views.battle_report_download)

    def test_authentication_required(self):
        self.assertEqual(self.app.test_client().get('/report/').status_code, 403)

    def test_finished_download_running_rejected_and_archive_frozen(self):
        data = fixture()
        with patch.object(self.views, 'check_session'), patch.object(battle_log, 'read_live', return_value=data):
            response = self.app.test_client().get('/report/')
            self.assertEqual(response.status_code, 200)
            self.assertIn('attachment;', response.headers['Content-Disposition'])
            data['MekodataRound1'][0]['phase'] = 'running'
            self.assertEqual(self.app.test_client().get('/report/').status_code, 409)
            data['MekodataRound1'][0].update(phase='archived', archive_id='saved')
            saved = fixture()
            with patch('lib.storage.competition.get_archive', return_value={'snapshot': {'tables': saved}}):
                self.assertEqual(self.app.test_client().get('/report/').json['summary']['accepted_captures'], 2)
                self.assertEqual(self.app.test_client().get('/archive/saved/').json['source'], 'archive')


if __name__ == '__main__':
    unittest.main()

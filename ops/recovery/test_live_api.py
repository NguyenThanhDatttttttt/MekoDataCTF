"""Run inside the ForcAD admin container. Uses only in-memory SQLite/Redis fixtures.

Exercises the actual recovery API and existing SLA code without touching a live contest.
"""
from contextlib import contextmanager
import json
from datetime import datetime, timezone
import sqlite3
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from flask import Flask
from lib import storage
from lib.storage import competition, round_control
from services.admin.viewsets import recovery
from services.admin.viewsets import round_control as round_views


class Cursor:
    def __init__(self, conn):
        self.cursor = conn.cursor()

    def execute(self, sql, params=()):
        self.cursor.execute(sql.replace('%s', '?'), params)

    def fetchone(self):
        return self.cursor.fetchone()


class Redis:
    def __init__(self):
        self.values = {}

    def set(self, key, value, nx=False, ex=None):
        if nx and key in self.values:
            return False
        self.values[key] = value
        return True

    def get(self, key):
        return self.values.get(key)

    def exists(self, key):
        return key in self.values

    def eval(self, script, numkeys, key, expected):
        if self.values.get(key) == expected:
            del self.values[key]
            return 1
        return 0


class LiveRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(':memory:', check_same_thread=False)
        self.addCleanup(self.conn.close)
        self.conn.executescript('''
            CREATE TABLE MekodataRoundControl(id INTEGER,enabled BOOLEAN,resetting BOOLEAN);
            INSERT INTO MekodataRoundControl VALUES(1,1,0);
            CREATE TABLE MekodataRound1(id INTEGER,phase TEXT,tick INTEGER,slot INTEGER,lab TEXT,
                                        competition_epoch INTEGER,timing TEXT);
            INSERT INTO MekodataRound1 VALUES(1,'running',8,1,'full_rounds',123,NULL);
            CREATE TABLE MekodataTickHealth(team_id INTEGER,tick INTEGER,probes INTEGER,downs INTEGER,
                                            last_status INTEGER,PRIMARY KEY(team_id,tick));
            CREATE TABLE MekodataSLA(team_id INTEGER,tick INTEGER,status INTEGER,points INTEGER,
                                    PRIMARY KEY(team_id,tick));
            CREATE TABLE TeamTasks(team_id INTEGER,task_id INTEGER,score INTEGER DEFAULT 0,status INTEGER DEFAULT 101);
            INSERT INTO TeamTasks(team_id,task_id) VALUES(1,1),(2,1),(3,1);
        ''')
        self.redis = Redis()
        self.teams = [SimpleNamespace(id=x) for x in (1, 2, 3)]
        self.tasks = [SimpleNamespace(id=1)]
        self.profile = {'tick_offset': 0, 'ticks_per_round': 10, 'probe_seconds': 30,
                        'preview_seconds': 0, 'check_seconds': 60}
        @contextmanager
        def cursor(*args, **kwargs):
            yield self.conn, Cursor(self.conn)
        self.patches = [
            patch.object(recovery, 'check_session', return_value=True),
            patch.object(round_views, 'check_session', return_value=True),
            patch.object(recovery.utils, 'db_cursor', cursor),
            patch.object(recovery.utils.RedisStorage, 'get', return_value=self.redis),
            patch.object(competition, 'profile', return_value=self.profile),
        ]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)
        self.app = Flask(__name__)
        self.app.add_url_rule('/api/admin/recovery/', view_func=recovery.recovery_status)
        self.app.add_url_rule('/api/admin/recovery/evidence/', view_func=recovery.recovery_evidence)
        self.app.add_url_rule('/api/admin/recovery/restore/', view_func=recovery.recovery_restore, methods=['POST'])
        self.app.add_url_rule('/api/admin/round-control/', view_func=round_views.round_control_update, methods=['POST'])
        self.client = self.app.test_client()
        self.body = {'team': 'team2', 'group': 'web', 'version': '20261203T040801000000Z-123456abcdef', 'confirm': 'RESTORE team2'}

    def post(self, body=None, origin='http://localhost'):
        return self.client.post('/api/admin/recovery/restore/', json=self.body if body is None else body,
                                headers={'Origin': origin})

    def test_running_tick8_is_accepted_without_waiting_for_pause(self):
        import eventlet
        with patch.object(eventlet, 'spawn_n'):
            response = self.post()
        self.assertEqual(response.status_code, 202)
        job = response.json['job']
        self.assertEqual(job['requested_context']['tick'], 8)
        self.assertTrue(job['requested_context']['running'])

    def test_status_enables_recovery_while_running(self):
        with patch.object(recovery, 'bridge', return_value={'teams': {}}):
            response = self.client.get('/api/admin/recovery/')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json['can_restore'])
        self.assertEqual(response.json['context']['tick'], 8)

    def test_duplicate_restore_and_bad_origin_are_rejected(self):
        import eventlet
        self.assertEqual(self.post(origin='http://other.invalid').status_code, 403)
        with patch.object(eventlet, 'spawn_n'):
            self.assertEqual(self.post().status_code, 202)
            self.assertEqual(self.post().status_code, 409)

    def test_evidence_feed_needs_private_token(self):
        with patch.object(recovery, 'TOKEN_FILE', SimpleNamespace(read_text=lambda: 'test-secret')):
            self.assertEqual(self.client.get('/api/admin/recovery/evidence/').status_code, 403)
            self.assertEqual(self.client.get('/api/admin/recovery/evidence/?after=-1',
                             headers={'X-Bridge-Token':'test-secret'}).status_code, 400)

    def test_evidence_feed_only_reads_and_whitelists_fields(self):
        queries=[]
        class EvidenceCursor:
            def execute(self, sql, params=()):
                queries.append(sql)
            def fetchone(self):
                return (datetime(2026,12,3,tzinfo=timezone.utc),)
            def fetchall(self):
                return [(10,1001,{'started_at':1000,'duration_ms':100,'tick':8,'status':101,
                                   'flag':'NEVER-PUBLISH','private_message':'NEVER-PUBLISH'},
                         '10.90.0.12','/checkers/full_rounds/sqli.py')]
        connection=SimpleNamespace(rollback=lambda: None)
        @contextmanager
        def cursor(*args,**kwargs):
            yield connection,EvidenceCursor()
        with patch.object(recovery.utils, 'db_cursor', cursor), patch.object(recovery, 'TOKEN_FILE', SimpleNamespace(read_text=lambda:'test-secret')):
            response=self.client.get('/api/admin/recovery/evidence/',headers={'X-Bridge-Token':'test-secret'})
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.json['events'][0]['team'],'team2')
        self.assertEqual(response.json['next'],10)
        self.assertNotIn('NEVER-PUBLISH',response.get_data(as_text=True))
        self.assertTrue(all(q.lstrip().startswith('SELECT') for q in queries))

    def test_recreating_and_resetting_are_rejected(self):
        self.conn.execute('UPDATE MekodataRoundControl SET resetting=1')
        self.conn.commit()
        self.assertEqual(self.post().status_code, 409)
        self.conn.execute('UPDATE MekodataRoundControl SET resetting=0')
        self.conn.execute("UPDATE MekodataRound1 SET phase='recreating'")
        self.conn.commit()
        self.assertEqual(self.post().status_code, 409)

    def test_stop_remains_available_but_start_is_blocked_during_recovery(self):
        self.redis.set(recovery.LOCK_KEY, 'active-restore')
        with patch.object(round_control, 'ensure_table'), patch.object(round_control, 'set_enabled') as set_enabled, patch.object(round_control, 'get_enabled', return_value=False):
            stopped = self.client.post('/api/admin/round-control/', json={'running': False}, headers={'Origin': 'http://localhost'})
            self.assertEqual(stopped.status_code, 200)
            set_enabled.assert_called_once_with(False)
            started = self.client.post('/api/admin/round-control/', json={'running': True}, headers={'Origin': 'http://localhost'})
            self.assertEqual(started.status_code, 409)

    def test_worker_refuses_contest_changed_before_activation(self):
        with self.app.app_context():
            context = recovery.gate(Cursor(self.conn))
            job = {'id': 'job1', 'team': 'team2', 'group': 'web', 'requested_context': context}
            self.redis.set(recovery.LOCK_KEY, job['id'])
            self.conn.execute('UPDATE MekodataRound1 SET competition_epoch=124')
            self.conn.commit()
            with patch.object(recovery, 'bridge') as bridge:
                recovery.work({'action': 'restore', **self.body}, job)
            bridge.assert_not_called()
            self.assertEqual(job['state'], 'failed')

    def test_tick8_stays_down_tick9_and_other_teams_progress_during_restore(self):
        # Use the real existing health/SLA functions, backed only by this fixture.
        def probe(args):
            team, task, tick = args
            return team.id, task.id, 104 if team.id == 2 else 101
        with patch.object(competition, 'health_probe', side_effect=probe):
            competition.run_health_probes(self.teams, self.tasks, 8)
        # Recovery made the endpoint healthy; the already-recorded DOWN stays sticky.
        with patch.object(competition, 'health_probe', side_effect=lambda args: (args[0].id, args[1].id, 101)):
            competition.run_health_probes(self.teams, self.tasks, 8)
        self.assertEqual(self.conn.execute('SELECT downs FROM MekodataTickHealth WHERE team_id=2 AND tick=8').fetchone()[0], 1)
        context = recovery.gate(Cursor(self.conn))
        job = {'id': 'job2', 'team': 'team2', 'group': 'web', 'requested_context': context}
        self.redis.set(recovery.LOCK_KEY, job['id'])
        restoring, release = threading.Event(), threading.Event()
        def bridge(*args, **kwargs):
            restoring.set()
            if not release.wait(5):
                raise RuntimeError('test timeout')
            return {'ok': True, 'validation': 'readiness', 'awaiting_scheduled_checker': True}
        state = {'phase': 'checking', 'tick': 8, 'deadline': time.time()+60, 'started_at': time.time()-200}
        with patch.object(recovery, 'bridge', side_effect=bridge), \
             patch.object(competition, 'lifecycle_lock', side_effect=AssertionError('Recovery must not lock ticker')), \
             patch.object(competition, 'state', side_effect=lambda: dict(state)), \
             patch.object(round_control, 'get_enabled', return_value=True), \
             patch.object(storage.game, 'get_current_game_config', return_value=SimpleNamespace(round_time=300)), \
             patch.object(storage.game, 'update_game_state'), \
             patch.object(storage.teams, 'get_teams', return_value=self.teams), \
             patch.object(storage.tasks, 'get_tasks', return_value=self.tasks), \
             patch.object(competition, 'verify', side_effect=lambda args: (args[0].id, args[1].id, 101)), \
             patch.object(competition, 'collect_puts'), \
             patch.object(competition, '_put_retry', {}), \
             patch.object(competition, 'update', side_effect=lambda **kwargs: state.update(kwargs)):
            worker = threading.Thread(target=recovery.work, args=({'action': 'restore', **self.body}, job))
            worker.start()
            try:
                self.assertTrue(restoring.wait(2))
                competition.pump()
                eight = self.conn.execute('SELECT status,points FROM MekodataSLA WHERE team_id=2 AND tick=8').fetchone()
                self.assertEqual(eight, (104, 0))
                state.update(phase='checking', tick=9)
                self.conn.execute('UPDATE MekodataRound1 SET tick=9')
                self.conn.commit()
                competition.pump()
                self.assertTrue(worker.is_alive(), 'Ticker must progress while restore is pending')
                self.assertEqual(self.conn.execute('SELECT status,points FROM MekodataSLA WHERE team_id=2 AND tick=8').fetchone(), eight)
                self.assertEqual(self.conn.execute('SELECT status,points FROM MekodataSLA WHERE team_id=2 AND tick=9').fetchone(), (101, 1))
                self.assertEqual(self.conn.execute('SELECT team_id,score FROM TeamTasks ORDER BY team_id').fetchall(), [(1, 2), (2, 1), (3, 2)])
            finally:
                release.set()
                worker.join(3)
        self.assertEqual(job['state'], 'done')
        self.assertEqual(job['started_context']['tick'], 8)


if __name__ == '__main__':
    unittest.main(verbosity=2)

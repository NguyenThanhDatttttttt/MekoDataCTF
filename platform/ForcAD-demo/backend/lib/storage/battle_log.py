"""Append-only operational audit and secret-free battle reports.

Accepted captures remain authoritative in StolenFlags. Audit outages never alter
the judge's result; failures are logged and reported as coverage limitations.
"""
from datetime import datetime, timezone, timedelta
import hashlib
import json
import logging

logger = logging.getLogger(__name__)

SCHEMA = '''CREATE TABLE IF NOT EXISTS MekodataBattleEvents (
    id BIGSERIAL PRIMARY KEY,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    event_type TEXT NOT NULL,
    data JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_battle_events_type_time
ON MekodataBattleEvents(event_type, occurred_at);
CREATE TABLE IF NOT EXISTS MekodataAuditCoverage (
    id INTEGER PRIMARY KEY CHECK (id=1),
    enabled_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO MekodataAuditCoverage(id) VALUES(1) ON CONFLICT DO NOTHING;'''

TABLES = {
    'Teams': 'id,name,ip,active',
    'Tasks': 'id,name,checker,active',
    'Flags': 'id,team_id,task_id,round,vuln_number',
    'StolenFlags': '*',
    'TeamTasks': 'team_id,task_id,status,stolen,lost,score,checks,checks_passed,public_message',
    'TeamTasksLog': 'id,round,team_id,task_id,status,stolen,lost,score,checks,checks_passed,public_message,ts',
    'MekodataRound1': '*', 'MekodataSLA': '*', 'MekodataTickHealth': '*',
    'MekodataTickResults': '*', 'MekodataBattleEvents': '*', 'MekodataAuditCoverage': '*',
    'GameConfig': '*', 'MekodataRoundControl': '*',
}


def append(event_type, data):
    from . import utils
    try:
        with utils.db_cursor() as (conn, cursor):
            try:
                cursor.execute('INSERT INTO MekodataBattleEvents(event_type,data) VALUES(%s,%s::jsonb)',
                               (event_type, json.dumps(data, default=str)))
                conn.commit()
            except Exception:
                conn.rollback()
                raise
    except Exception:
        # Do not turn an accepted flag into an HTTP error after scoring committed.
        logger.exception('BATTLE AUDIT WRITE FAILED event_type=%s', event_type)


def fingerprint(value):
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, default=str).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def request_event(meta, flags, results, status, error=None):
    """Bounded batch event; never store team tokens, raw flags or request bodies."""
    from . import utils
    identities = {}
    try:
        candidates = [f for f in flags if isinstance(f, str) and len(f) <= 64]
        if candidates:
            with utils.db_cursor(dict_cursor=True) as (conn, cursor):
                try:
                    cursor.execute('SELECT flag,id,team_id,task_id,round FROM Flags WHERE flag=ANY(%s)',
                                   (candidates,))
                    identities = {row['flag']: dict(row) for row in cursor.fetchall()}
                finally:
                    conn.rollback()
    except Exception:
        logger.exception('BATTLE AUDIT flag identity lookup failed')
    rows = []
    for index, flag in enumerate(flags):
        result = results[index] if index < len(results) else None
        identity = identities.get(flag, {}) if isinstance(flag, str) else {}
        rows.append({'index': index, 'flag_sha256': fingerprint(flag),
                     'flag_id': identity.get('id'), 'flag_tick': identity.get('round'),
                     'processed_at': (meta.get('processed_at') or [])[index] if index < len(meta.get('processed_at') or []) else None,
                     'accepted': result.submit_ok if result else None,
                     'message': result.message if result else 'Not processed / result unavailable',
                     'victim_id': identity.get('team_id') or (result.victim_id or None if result else None),
                     'task_id': identity.get('task_id') or (result.task_id or None if result else None),
                     'attacker_delta': result.attacker_delta if result else None,
                     'victim_delta': result.victim_delta if result else None})
    append('flag_submission_request', dict(meta, http_status=status, error=error,
                                         completed_at=datetime.now(timezone.utc).isoformat(),
                                         results=rows))


def read_live():
    from . import competition, utils
    with utils.db_cursor(dict_cursor=True) as (conn, cursor):
        try:
            # All tables must refer to one instant, even while a late request finishes.
            conn.rollback()
            cursor.execute('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
            tables = {}
            for table, columns in TABLES.items():
                cursor.execute('SELECT ' + columns + ' FROM ' + table + ' ORDER BY 1')
                tables[table] = [dict(row) for row in cursor.fetchall()]
            lifecycle = (tables.get('MekodataRound1') or [{}])[0]
            if lifecycle.get('configured') and lifecycle.get('phase') == 'finished':
                tables['RuCTFENormalizedStandings'] = competition.scores(lifecycle, cursor=cursor)
            conn.rollback()
            return tables
        except Exception:
            conn.rollback()
            raise


def build_report(tables, archive_id=None):
    def instant(value):
        parsed = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            raise ValueError('Timestamp without timezone')
        return parsed.astimezone(timezone.utc)

    teams = {r['id']: {k: r[k] for k in ('id', 'name', 'ip')} for r in tables.get('Teams', [])}
    tasks = {r['id']: {k: r[k] for k in ('id', 'name', 'checker')} for r in tables.get('Tasks', [])}
    flags = {r['id']: r for r in tables.get('Flags', [])}
    seen, captures = set(), []
    for row in sorted(tables.get('StolenFlags', []), key=lambda r:
                      (instant(r['submit_time']), r['flag_id'], r['attacker_id'])):
        flag = flags[row['flag_id']]
        submitted = instant(row['submit_time'])
        captures.append({'event_id': f"capture:{flag['id']}:{row['attacker_id']}",
                         'attacker': teams[row['attacker_id']], 'victim': teams[flag['team_id']],
                         'service': tasks[flag['task_id']], 'flag_id': flag['id'],
                         'flag_tick': flag['round'], 'vulnerability_number': flag.get('vuln_number'),
                         'submitted_at': submitted.isoformat(),
                         'submitted_at_vietnam': submitted.astimezone(timezone(timedelta(hours=7))).isoformat(),
                         'first_accepted_for_flag': flag['id'] not in seen})
        seen.add(flag['id'])
    safe_history = {}
    for table in ('TeamTasks', 'TeamTasksLog'):
        safe_history[table] = [{k: v for k, v in row.items()
                                if k not in ('private_message', 'command')}
                               for row in tables.get(table, [])]
    report = {'schema_version': 2, 'exported_at': datetime.now(timezone.utc).isoformat(),
            'archive_id': archive_id, 'source': 'archive' if archive_id else 'finished_competition',
            'coverage': {'audit_enabled_at': tables.get('MekodataAuditCoverage', []),
                         'submission_events_available': 'MekodataBattleEvents' in tables,
                         'limitations': [
                             'Detailed auditing begins at audit_enabled_at; earlier rejected submissions cannot be recovered.',
                             'Capture time is acceptance time, not the time of exploitation or flag extraction.',
                             'No exploit payloads, terminal recording or packet capture are collected.',
                             'Requests rejected by nginx before reaching the receiver are only in nginx access logs.',
                             'source_ip is the receiver TCP peer; forwarded headers are unverified claims.',
                             'Audit write failures are logged in receiver/ticker logs; accepted captures remain in StolenFlags.',
                         ]},
            'summary': {'accepted_captures': len(captures), 'generated_flags': len(flags),
                        'request_events': sum(r['event_type'] == 'flag_submission_request'
                                              for r in tables.get('MekodataBattleEvents', []))},
            'competition_state': tables.get('MekodataRound1', []),
            'game_config': tables.get('GameConfig', []),
            'round_control': tables.get('MekodataRoundControl', []),
            'teams': list(teams.values()), 'services': list(tasks.values()), 'captures': captures,
            'flags': [{k: row.get(k) for k in ('id', 'team_id', 'task_id', 'round', 'vuln_number')}
                      for row in flags.values()],
            'events': tables.get('MekodataBattleEvents', []),
            'team_tasks': safe_history['TeamTasks'], 'checker_history': safe_history['TeamTasksLog'],
            'sla': tables.get('MekodataSLA', []), 'tick_health': tables.get('MekodataTickHealth', []),
            'tick_results': tables.get('MekodataTickResults', [])}
    if 'RuCTFENormalizedStandings' in tables:
        report['standings'] = {'method': 'ructfe_2012_normalized',
                               'teams': tables['RuCTFENormalizedStandings']}

    def json_time(value):
        if isinstance(value, datetime):
            return instant(value).isoformat()
        if isinstance(value, dict):
            return {key: json_time(child) for key, child in value.items()}
        if isinstance(value, list):
            return [json_time(child) for child in value]
        return value
    return json_time(report)

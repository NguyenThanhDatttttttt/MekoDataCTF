"""Read-only checker timeline. Never schedules probes or changes competition data."""
import uuid
from flask import jsonify, request
from lib.storage import utils, lab_profile, round_schedule
from .authentication import check_session
from .utils import abort_with_error

EVENTS = {'checker_put': 'PUT', 'checker_check': 'CHECK',
          'checker_get': 'GET', 'health_probe': 'CHECK (health)',
          'checker_verdict': 'VERDICT'}


def normalize(tables):
    teams = {int(t['id']): t for t in tables.get('Teams', [])}
    tasks = {int(t['id']): t for t in tables.get('Tasks', [])}
    state = (tables.get('MekodataRound1') or [{}])[0]
    slots = dict(state.get('inactive_slots') or {})
    if state.get('slot'):
        slots[str(state['slot'])] = state
    result = []
    # Round identity comes from the service's checker path, not current UI state.
    for event in tables.get('MekodataBattleEvents', []):
        if event['event_type'] not in EVENTS:
            continue
        d = event.get('data') or {}
        task = tasks.get(d.get('task_id'), {})
        team = teams.get(d.get('team_id'), {})
        checker = task.get('checker', '')
        round_no, offset = None, 0
        for lab, profile in lab_profile.PROFILES.items():
            if checker.startswith(profile['prefix']):
                selected = next((int(s) for s, value in slots.items() if value.get('lab') == lab), None)
                settings = (lab_profile.for_slot(lab, selected, state.get('timing')) if selected
                            else round_schedule.apply_timing(profile, state.get('timing')))
                round_no = selected or profile.get('round', 1)
                offset = settings.get('tick_offset', 0)
                break
        tick = d.get('tick')
        local_tick = tick - offset if isinstance(tick, int) else tick
        result.append({'id': event['id'], 'occurred_at': str(event['occurred_at']),
                       'operation': EVENTS[event['event_type']], 'round': round_no,
                       'tick': local_tick, 'overall_tick': tick,
                       'team_id': d.get('team_id'), 'team': team.get('name', 'Unknown'),
                       'task_id': d.get('task_id'), 'service': task.get('name', 'Unknown'),
                       'status': d.get('status'), 'started_at': d.get('started_at'),
                       'duration_ms': d.get('duration_ms'), 'reason': d.get('reason')})
    return sorted(result, key=lambda r: (r['occurred_at'], r['id']))


def tick_details():
    check_session()
    archive = request.args.get('archive', '')
    if archive:
        try:
            uuid.UUID(archive)
        except ValueError:
            abort_with_error('Invalid archive id', 400)
    filters = {}
    for key in ('round', 'tick', 'team_id', 'task_id'):
        value = request.args.get(key, '')
        if value:
            try:
                filters[key] = int(value)
                if not 1 <= filters[key] <= 2147483647:
                    raise ValueError()
            except ValueError:
                abort_with_error('Invalid filter: ' + key, 400)
    with utils.db_cursor(dict_cursor=True) as (conn, c):
        try:
            conn.rollback()
            c.execute('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
            c.execute("SET LOCAL statement_timeout = '5s'")
            c.execute("SELECT id,created_at FROM MekodataArchives ORDER BY created_at DESC")
            archives = [dict(r) for r in c.fetchall()]
            tables = {}
            if archive:
                # Project only safe fields; never return raw snapshot or flag/token data.
                c.execute("SELECT snapshot->'tables'->'Teams' AS teams, snapshot->'tables'->'Tasks' AS tasks, snapshot->'tables'->'MekodataBattleEvents' AS events, snapshot->'tables'->'MekodataRound1' AS lifecycle FROM MekodataArchives WHERE id=%s", (archive,))
                row = c.fetchone()
                if not row:
                    abort_with_error('Archive not found', 404)
                tables = {'Teams': row['teams'] or [], 'Tasks': row['tasks'] or [],
                          'MekodataBattleEvents': row['events'] or [], 'MekodataRound1': row['lifecycle'] or []}
            else:
                for table, columns in [('Teams', 'id,name'), ('Tasks', 'id,name,checker')]:
                    c.execute('SELECT ' + columns + ' FROM ' + table)
                    tables[table] = [dict(r) for r in c.fetchall()]
                c.execute('SELECT id,occurred_at,event_type,data FROM MekodataBattleEvents WHERE event_type=ANY(%s) ORDER BY occurred_at,id', (list(EVENTS),))
                tables['MekodataBattleEvents'] = [dict(r) for r in c.fetchall()]
                c.execute('SELECT lab,slot,inactive_slots,timing FROM MekodataRound1')
                tables['MekodataRound1'] = [dict(r) for r in c.fetchall()]
        finally:
            conn.rollback()
    rows = normalize(tables)
    options = {'teams': sorted({(r['team_id'], r['team']) for r in rows if r['team_id']}),
               'services': sorted({(r['task_id'], r['service']) for r in rows if r['task_id']})}
    matched = [r for r in rows if all(r.get(k) == v for k, v in filters.items())]
    return jsonify({'archives': archives, 'options': options, 'rows': matched[:10000],
                    'total': len(matched), 'truncated': len(matched) > 10000,
                    'source': archive or 'live'})

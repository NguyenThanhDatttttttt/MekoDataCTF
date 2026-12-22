"""Submission permissions independent of team activity and checker scheduling."""
from . import utils


def ensure_schema():
    with utils.db_cursor() as (conn, cursor):
        cursor.execute('''CREATE TABLE IF NOT EXISTS MekodataSubmissionBans (
            team_id INTEGER PRIMARY KEY REFERENCES Teams(id) ON DELETE CASCADE,
            banned BOOLEAN NOT NULL,
            revision BIGINT NOT NULL
        )''')
        conn.commit()


def is_banned(team_id):
    with utils.db_cursor() as (_, cursor):
        cursor.execute('SELECT banned FROM MekodataSubmissionBans WHERE team_id=%s', (team_id,))
        row = cursor.fetchone()
        return bool(row and row[0])


def set_ban(team_id, banned, revision):
    with utils.db_cursor() as (conn, cursor):
        cursor.execute('SELECT 1 FROM Teams WHERE id=%s', (team_id,))
        if not cursor.fetchone():
            return None
        cursor.execute('''INSERT INTO MekodataSubmissionBans VALUES (%s,%s,%s)
            ON CONFLICT(team_id) DO UPDATE SET banned=EXCLUDED.banned, revision=EXCLUDED.revision
            WHERE MekodataSubmissionBans.revision <= EXCLUDED.revision''', (team_id, banned, revision))
        cursor.execute('SELECT banned,revision FROM MekodataSubmissionBans WHERE team_id=%s', (team_id,))
        row = cursor.fetchone()
        conn.commit()
        return {'banned': row[0], 'revision': row[1]}

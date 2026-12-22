"""Export battle events and accepted flag captures from live PostgreSQL or a saved competition archive.

Read-only: never stops, archives or resets a competition. No flag values or team tokens.
Run after the competition: python export_battle_log.py
Or export an existing archive: python export_battle_log.py --archive-id UUID
"""
import argparse
from datetime import datetime, timezone, timedelta
import importlib.util
import json
from pathlib import Path
import subprocess
import uuid

import procs


ROOT = Path(__file__).resolve().parent.parent
# Share the pure report builder with the admin download endpoint (no backend dependencies).
spec = importlib.util.spec_from_file_location(
    'battle_report', ROOT / 'platform/ForcAD-demo/backend/lib/storage/battle_log.py')
battle_report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(battle_report)
TABLES = battle_report.TABLES
build_report = battle_report.build_report
LOCAL_TIME = timezone(timedelta(hours=7))


def read_tables(archive_id=None):
    if archive_id:
        # UUID validation also keeps the SQL literal below fixed in shape.
        archive_id = str(uuid.UUID(archive_id))
        query = "SELECT snapshot FROM MekodataArchives WHERE id='" + archive_id + "';"
    else:
        parts = []
        for table, columns in TABLES.items():
            parts.append("'" + table + "', (SELECT COALESCE(json_agg(r),'[]'::json) FROM "
                         '(SELECT ' + columns + ' FROM ' + table + ' ORDER BY 1) r)')
        query = 'SELECT json_build_object(' + ','.join(parts) + ');'
    # One SELECT gives a consistent database snapshot. Credentials stay in the container.
    command = ['docker', 'compose', '-f', str(ROOT / 'platform/ForcAD-demo/docker-compose.yml'),
               'exec', '-T', 'postgres', 'sh', '-c',
               'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"']
    result = procs.run(command, input=query, timeout=60, cwd=str(ROOT))
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    if not result.stdout.strip():
        raise ValueError('Không tìm thấy hồ sơ lưu trữ.')
    data = json.loads(result.stdout)
    return data['tables'] if archive_id else data



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive-id', help='UUID của hồ sơ đã lưu; mặc định đọc cuộc thi hiện tại')
    parser.add_argument('--output', type=Path, help='Đường dẫn JSON mới (không ghi đè tệp có sẵn)')
    args = parser.parse_args()
    try:
        report = build_report(read_tables(args.archive_id), args.archive_id)
        if not args.archive_id:
            report['source'] = 'live_database'
        path = args.output or (ROOT / 'artifacts/battle-logs' /
                              ('battle-log-' + datetime.now(LOCAL_TIME).strftime('%Y%m%d-%H%M%S') + '.json'))
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('x', encoding='utf-8') as output:
            json.dump(report, output, ensure_ascii=False, indent=2)
            output.write('\n')
        print(path.resolve())
        print('Accepted captures:', report['summary']['accepted_captures'])
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.TimeoutExpired) as exc:
        parser.exit(1, str(exc) + '\n')


if __name__ == '__main__':
    main()

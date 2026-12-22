"""Shared transport, flag storage, and service bootstrap for Round 2 crypto challenges.

Challenge-specific code lives in challenges/<service>/challenge.py. This is an
educational lab model, not vulnerable Windows CryptoAPI or OpenSSL.
"""
import argparse
from contextlib import contextmanager
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import socketserver
import sqlite3
import sys
import threading
import time
from protocol import G, N, MAX_LINE, SERVICES
from challenges.curveball import challenge as curveball
from challenges.padding_oracle import challenge as padding_oracle
from challenges.ecdsa_nonce import challenge as ecdsa_nonce

CHALLENGES = {
    'curveball': curveball,
    'padding_oracle': padding_oracle,
    'ecdsa_nonce': ecdsa_nonce,
}

SQLITE_MAX_PAGES = 8192  # 32 MiB per challenge database.
MAX_REQUESTS_PER_CONNECTION = 100
MAX_CONNECTIONS_PER_SOURCE = 8


class Service:
    def __init__(self, name, config):
        if name not in SERVICES:
            raise ValueError('unknown service')
        self.name = name
        self.config = config
        self.patched = str(os.environ.get('PATCHED', config.get('patched', '0'))) == '1'
        self.path = Path(config['data_dir']) / (name + '.sqlite')
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript('''CREATE TABLE IF NOT EXISTS secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS flags (id TEXT PRIMARY KEY, value TEXT NOT NULL, tick INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value INTEGER NOT NULL);''')
            db.execute('INSERT OR IGNORE INTO metadata VALUES (?, ?)', ('current_tick', -1))
            db.execute('INSERT OR IGNORE INTO metadata VALUES (?, ?)', ('competition_epoch', 0))
            newest_tick = db.execute('SELECT MAX(tick) FROM flags').fetchone()[0]
            current_tick = db.execute(
                'SELECT value FROM metadata WHERE key=?', ('current_tick',)
            ).fetchone()[0]
            current_tick = max(current_tick, newest_tick if newest_tick is not None else -1)
            db.execute('UPDATE metadata SET value=? WHERE key=?',
                       (current_tick, 'current_tick'))
            if current_tick >= 0:
                newest = db.execute(
                    'SELECT id FROM flags WHERE tick=? ORDER BY id LIMIT 1',
                    (current_tick,)
                ).fetchone()
                if newest:
                    db.execute('DELETE FROM flags WHERE id<>?', (newest[0],))
                else:
                    db.execute('DELETE FROM flags')
            else:
                db.execute('DELETE FROM flags')
            for key in ('private', 'nonce', 'aes', 'mac'):
                db.execute('INSERT OR IGNORE INTO secrets VALUES (?, ?)', (key, secrets.token_hex(32)))
            self.keys = dict(db.execute('SELECT key,value FROM secrets'))
        self.private = int(self.keys['private'], 16) % (N - 1) + 1
        self.nonce = int(self.keys['nonce'], 16) % (N - 1) + 1
        self.public = G * self.private

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=15)
        try:
            db.execute('PRAGMA journal_mode=WAL')
            db.execute(f'PRAGMA max_page_count={SQLITE_MAX_PAGES}')
            db.execute('PRAGMA busy_timeout=15000')
            with db:
                yield db
        finally:
            db.close()

    def flag(self, record):
        if not isinstance(record, str) or len(record) > 100:
            raise ValueError('record')
        with self.connect() as db:
            row = db.execute('SELECT value FROM flags WHERE id=?', (record,)).fetchone()
        if not row:
            raise ValueError('record')
        return row[0]

    def dispatch(self, req):
        op = req.get('op')
        if op == 'info':
            return {'ok': True, 'service': self.name, 'protocol': 'line-json-v1',
                    'patched': self.patched,
                    'operations': CHALLENGES[self.name].OPERATIONS}
        if op in ('put', 'get', 'prune', 'reset'):
            token = req.get('token', '')
            if not isinstance(token, str) or not hmac.compare_digest(token, self.config['admin_token']):
                return {'ok': False, 'error': 'unauthorized'}
            if op == 'get':
                return {'ok': True, 'flag': self.flag(req['record'])}
            if op == 'reset':
                # Explicit administrative reset; a delayed PUT cannot reset a run.
                with self.connect() as db:
                    db.execute('BEGIN IMMEDIATE')
                    db.execute('DELETE FROM flags')
                    db.execute('UPDATE metadata SET value=-1 WHERE key=?', ('current_tick',))
                return {'ok': True}
            if op == 'prune':
                before_tick = int(req['before_tick'])
                if not 0 <= before_tick <= 1000000:
                    raise ValueError('before_tick')
                with self.connect() as db:
                    db.execute('BEGIN IMMEDIATE')
                    current_tick = db.execute(
                        'SELECT value FROM metadata WHERE key=?', ('current_tick',)
                    ).fetchone()[0]
                    if before_tick > current_tick:
                        db.execute('UPDATE metadata SET value=? WHERE key=?',
                                   (before_tick, 'current_tick'))
                    db.execute('DELETE FROM flags WHERE tick < ?', (before_tick,))
                return {'ok': True}
            record, flag, tick = req['record'], req['flag'], int(req['tick'])
            epoch = int(req.get('epoch', 0))
            if not isinstance(record, str) or not re.fullmatch(r'[a-f0-9]{24}', record):
                raise ValueError('record')
            if not isinstance(flag, str) or not re.fullmatch(r'MekoDataCTF\{[a-f0-9]{32}\}', flag):
                raise ValueError('flag')
            if not 0 <= tick <= 1000000:
                raise ValueError('tick')
            if not 0 <= epoch <= 9223372036854775807:
                raise ValueError('epoch')
            with self.connect() as db:
                db.execute('BEGIN IMMEDIATE')
                current_epoch = db.execute(
                    'SELECT value FROM metadata WHERE key=?', ('competition_epoch',)
                ).fetchone()[0]
                if epoch < current_epoch:
                    return {'ok': False, 'error': 'stale_epoch'}
                current_tick = db.execute(
                    'SELECT value FROM metadata WHERE key=?', ('current_tick',)
                ).fetchone()[0]
                if epoch > current_epoch:
                    db.execute('DELETE FROM flags')
                    db.execute('UPDATE metadata SET value=? WHERE key=?', (epoch, 'competition_epoch'))
                    db.execute('UPDATE metadata SET value=-1 WHERE key=?', ('current_tick',))
                    current_tick = -1
                if tick < current_tick:
                    return {'ok': False, 'error': 'stale_tick'}
                if tick > current_tick:
                    db.execute('DELETE FROM flags')
                    db.execute('UPDATE metadata SET value=? WHERE key=?',
                               (tick, 'current_tick'))
                existing = db.execute('SELECT value,tick FROM flags WHERE id=?', (record,)).fetchone()
                if existing and existing != (flag, tick):
                    return {'ok': False, 'error': 'record_conflict'}
                if existing:
                    # Repair any same-tick duplicate left by an older service build.
                    db.execute('DELETE FROM flags WHERE id<>?', (record,))
                else:
                    # A challenge service has one active flag. A retried or
                    # re-keyed PUT for this tick replaces its previous record.
                    db.execute('DELETE FROM flags')
                    db.execute('INSERT INTO flags(id,value,tick) VALUES (?,?,?)', (record, flag, tick))
            return {'ok': True, 'record': record}
        if op == 'targets':
            with self.connect() as db:
                rows = db.execute('SELECT id,tick FROM flags ORDER BY tick DESC,id LIMIT 30').fetchall()
            return {'ok': True, 'targets': [{'record': r, 'tick': t} for r, t in rows]}
        result = CHALLENGES[self.name].dispatch(self, op, req)
        return result if result is not None else {'ok': False, 'error': 'unknown_operation'}

    def handle(self, req):
        if not isinstance(req, dict):
            return {'ok': False, 'error': 'invalid_request'}
        try:
            return self.dispatch(req)
        except (ValueError, KeyError, TypeError, AssertionError, OverflowError,
                RecursionError, sqlite3.Error):
            return {'ok': False, 'error': 'invalid_request'}


def serve_stream(service, source, output, observe=None):
    requests = 0
    while True:
        if observe:
            observe["stage"] = "read"
        line = source.readline(MAX_LINE + 1)
        if not line:
            if observe:
                observe["reason"] = "peer_eof"
            return
        if len(line) > MAX_LINE or not line.endswith(b'\n'):
            if observe:
                observe["reason"] = "line_too_long"
            output.write(b'{"ok":false,"error":"line_too_long"}\n')
            output.flush()
            return
        try:
            result = service.handle(json.loads(line))
        except (ValueError, UnicodeError, RecursionError):
            result = {'ok': False, 'error': 'invalid_json'}
        if observe:
            observe["stage"] = "write"
        output.write(json.dumps(result, separators=(',', ':')).encode() + b'\n')
        output.flush()
        requests += 1
        if observe:
            observe["requests"] = requests
        if requests >= MAX_REQUESTS_PER_CONNECTION:
            if observe:
                observe["reason"] = "request_limit"
            return


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--service', required=True, choices=SERVICES)
    parser.add_argument('--config', required=True)
    parser.add_argument('--stdio', action='store_true', help='ncat --exec transport')
    parser.add_argument('--host', default='0.0.0.0')
    parser.add_argument('--port', type=int)
    args = parser.parse_args()
    config = json.loads(Path(args.config).read_text())
    app = Service(args.service, config)
    if args.stdio:
        serve_stream(app, sys.stdin.buffer, sys.stdout.buffer)
        return
    capacity = 24
    reserved = args.service in ('curveball', 'padding_oracle', 'ecdsa_nonce')
    source_limit = 16 if reserved else MAX_CONNECTIONS_PER_SOURCE
    player_source_limit = 12 if reserved else source_limit
    checker_capacity = 4 if reserved else 0
    player_capacity = capacity - checker_capacity
    checker_ips = frozenset(config.get('checker_source_ips', ())) if reserved else frozenset()
    role_connections = {"player": 0, "checker": 0}
    slots = threading.BoundedSemaphore(capacity)
    source_lock = threading.Lock()
    source_connections = {}
    counters = {"accepted_total": 0, "rejected_total": 0}
    rejected_by_reason = {}

    def diagnostic(event, source, port, **fields):
        # Caller holds source_lock. Never serialize requests, flags or credentials.
        row = {"event": "crypto_connection", "time_unix": round(time.time(), 6),
               "service": args.service, "pid": os.getpid(), "listen_host": args.host,
               "listen_port": args.port or SERVICES[args.service],
               "kind": event, "source_ip": source, "source_port": port,
               "active_source": source_connections.get(source, 0),
               "active_total": sum(source_connections.values()),
               "source_limit": source_limit, "global_limit": capacity,
               "role": "checker" if source in checker_ips else "player",
               "active_players": role_connections["player"],
               "active_checkers": role_connections["checker"],
               "player_source_limit": player_source_limit,
               "player_capacity": player_capacity, "checker_capacity": checker_capacity,
               **counters, **fields}
        try:
            print(json.dumps(row, separators=(',', ':')), file=sys.stderr, flush=True)
        except OSError:
            pass  # Diagnostic output must not change the protocol response.

    def release_source(source):
        role = "checker" if source in checker_ips else "player"
        role_connections[role] -= 1
        active = source_connections.get(source, 0) - 1
        if active > 0:
            source_connections[source] = active
        else:
            source_connections.pop(source, None)

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            self.request.settimeout(25)
            started = time.monotonic()
            observed = {"requests": 0, "reason": "handler_returned", "stage": "read"}
            error = {}
            try:
                serve_stream(app, self.rfile, self.wfile, observed)
            except (OSError, ValueError) as exc:
                observed["reason"] = ("idle_timeout" if isinstance(exc, TimeoutError)
                                      else "connection_error")
                error = {"exception": type(exc).__name__, "errno": getattr(exc, "errno", None)}
            finally:
                with source_lock:
                    diagnostic("closed", *self.client_address, **observed, **error,
                               duration_ms=round((time.monotonic() - started) * 1000, 3))

    class Server(socketserver.ThreadingTCPServer):
        allow_reuse_address = True
        daemon_threads = True

        def process_request(self, request, address):
            source, port = address
            with source_lock:
                reason = None
                role = "checker" if source in checker_ips else "player"
                role_limit = checker_capacity if role == "checker" else player_capacity
                per_ip_limit = checker_capacity if role == "checker" else player_source_limit
                if source_connections.get(source, 0) >= per_ip_limit:
                    reason = "checker_limit" if role == "checker" else "source_limit"
                elif reserved and role_connections[role] >= role_limit:
                    reason = "checker_limit" if role == "checker" else "player_capacity"
                elif not slots.acquire(blocking=False):
                    reason = "global_limit"
                if reason:
                    counters["rejected_total"] += 1
                    rejected_by_reason[reason] = rejected_by_reason.get(reason, 0) + 1
                    diagnostic("rejected", source, port, reason=reason,
                               rejected_reason_total=rejected_by_reason[reason])
                    request.close()
                    return
                source_connections[source] = source_connections.get(source, 0) + 1
                role_connections[role] += 1
                counters["accepted_total"] += 1
                diagnostic("accepted", source, port)
            try:
                super().process_request(request, address)
            except Exception as exc:
                with source_lock:
                    release_source(source)
                    slots.release()
                    counters["rejected_total"] += 1
                    reason = "thread_start_error"
                    rejected_by_reason[reason] = rejected_by_reason.get(reason, 0) + 1
                    diagnostic("rejected", source, port, reason=reason,
                               rejected_reason_total=rejected_by_reason[reason],
                               exception=type(exc).__name__, errno=getattr(exc, "errno", None))
                raise

        def process_request_thread(self, request, address):
            try:
                super().process_request_thread(request, address)
            finally:
                with source_lock:
                    slots.release()
                    release_source(address[0])

    with Server((args.host, args.port or SERVICES[args.service]), Handler) as server:
        print(f'{args.service} line-JSON listening on {args.host}:{server.server_address[1]}', flush=True)
        server.serve_forever()


if __name__ == '__main__':
    main()

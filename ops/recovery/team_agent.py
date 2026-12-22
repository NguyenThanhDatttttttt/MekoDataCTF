#!/usr/bin/env python3
"""Independent, root-owned code history. No flag storage or checker RPC changes."""
import base64
import contextlib
import ctypes
import fcntl
import gzip
import hashlib
import importlib.util
import json
import marshal
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import select
import socket
import stat
import shutil
import subprocess
import struct
import sys
import tempfile
import time
import threading
import quality

STORE = Path('/var/lib/meko-recovery')
GROUPS = {
    'web': ('/opt/meko-boutique', ['meko-boutique.service'], [8080, 8081]),
    'curveball': ('/opt/meko-crypto/challenges/curveball', ['meko-crypto@curveball.service'], [9011]),
    'padding_oracle': ('/opt/meko-crypto/challenges/padding_oracle', ['meko-crypto@padding_oracle.service'], [9012]),
    'ecdsa_nonce': ('/opt/meko-crypto/challenges/ecdsa_nonce', ['meko-crypto@ecdsa_nonce.service'], [9013]),
}
EXT = {'.py', '.html', '.css', '.js', '.svg', '.txt', '.md', '.j2'}
LIMIT = 8 * 1024 * 1024
VERSION = re.compile(r'^[0-9]{8}T[0-9]{12}Z-[a-f0-9]{12}$')


def init():
    STORE.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(STORE, 0o700)


@contextlib.contextmanager
def locked(blocking=True):
    init()
    with (STORE / 'agent.lock').open('a') as fh:
        fcntl.flock(fh, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        yield


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as fh:
            json.dump(value, fh, ensure_ascii=False)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def audit(event, **fields):
    if shutil.disk_usage(STORE).free < 128 * 1024 * 1024:
        return  # preserve space for the running lab; existing history is never purged
    with (STORE / 'audit.jsonl').open('a') as fh:
        fh.write(json.dumps({'at': time.time(), 'event': event, **fields}) + '\n')


def valid_path(name):
    p = PurePosixPath(name)
    return (isinstance(name, str) and not p.is_absolute() and bool(p.parts)
            and all(x not in ('.', '..') and not x.startswith('.') for x in p.parts)
            and not any(x in ('__pycache__', 'node_modules', 'venv') or x.endswith('.bak') for x in p.parts)
            and p.suffix in EXT)


def root_for(group):
    if group not in GROUPS:
        raise ValueError('Unknown service')
    root = Path(GROUPS[group][0])
    if root.is_symlink() or not root.is_dir():
        raise ValueError('Code directory missing or symlink')
    return root


@contextlib.contextmanager
def parent_fd(root, name, create=False, owner=None):
    """Walk with openat/O_NOFOLLOW so team edits cannot race a privileged restore."""
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part in PurePosixPath(name).parts[:-1]:
            if create:
                try:
                    os.mkdir(part, mode=0o755, dir_fd=fd)
                    if owner:
                        os.chown(part, *owner, dir_fd=fd, follow_symlinks=False)
                except FileExistsError:
                    pass
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def read_files(group):
    root = Path(GROUPS[group][0])
    if root.is_symlink():
        raise ValueError('Code directory is a symlink')
    if not root.exists():
        return {}
    rows, total = {}, 0
    for folder, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = sorted(d for d in dirs if not d.startswith('.') and d not in
                         ('__pycache__', 'node_modules', 'venv') and not d.endswith('.bak')
                         and not (Path(folder) / d).is_symlink())
        for name in sorted(files):
            p = Path(folder) / name
            rel = p.relative_to(root).as_posix()
            if not valid_path(rel):
                continue
            # Never follow a file symlink, including during concurrent team edits.
            with parent_fd(root, rel) as parent:
                fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            try:
                before = os.fstat(fd)
                if not stat.S_ISREG(before.st_mode):
                    raise ValueError('Special file in code tree')
                data = b''
                while True:
                    chunk = os.read(fd, 65536)
                    if not chunk:
                        break
                    data += chunk
                    if len(data) > LIMIT:
                        raise ValueError('Code snapshot too large')
                after = os.fstat(fd)
            finally:
                os.close(fd)
            if (before.st_mtime_ns, before.st_size) != (after.st_mtime_ns, after.st_size):
                raise ValueError('Code changing; retry snapshot')
            total += len(data)
            if total > LIMIT or len(rows) >= 2000:
                raise ValueError('Code snapshot too large')
            rows[rel] = {'data': base64.b64encode(data).decode(), 'sha': hashlib.sha256(data).hexdigest(),
                         'mode': stat.S_IMODE(before.st_mode) & 0o777, 'uid': before.st_uid, 'gid': before.st_gid,
                         'mtime_ns': before.st_mtime_ns, 'ctime_ns': before.st_ctime_ns}
    return rows


def digest(files):
    # Permissions also affect executability/readability and belong in the version.
    return hashlib.sha256(json.dumps({k: [v['sha'], v['mode'], v['uid'], v['gid']]
                                     for k, v in sorted(files.items())}, sort_keys=True).encode()).hexdigest()


def service_state(group):
    result = {}
    for unit in GROUPS[group][1]:
        p = subprocess.run(['systemctl', 'show', unit, '--property=ActiveState,SubState,MainPID,Result,NRestarts,ExecMainStartTimestamp,ExecMainStartTimestampMonotonic,InvocationID'],
                           capture_output=True, text=True, timeout=5)
        result[unit] = dict(line.split('=', 1) for line in p.stdout.splitlines() if '=' in line)
    return result


def directory(group):
    path = STORE / group
    path.mkdir(mode=0o700, exist_ok=True)
    return path


def index(group):
    try:
        return json.loads((directory(group) / 'index.json').read_text())
    except FileNotFoundError:
        return []


def read_json(path, default=None):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return {} if default is None else default


def bytecode_consistent(group, files):
    """Reject a potentially reusable .pyc that differs from the saved source."""
    root = Path(GROUPS[group][0])
    pairs = []
    try:
        for name, info in files.items():
            if not name.endswith('.py'):
                continue
            source = base64.b64decode(info['data'])
            code = compile(source, str(root/name), 'exec', dont_inherit=True, optimize=0)
            cached = Path(importlib.util.cache_from_source(str(root/name)))
            if not cached.exists():
                continue
            with parent_fd(root, cached.relative_to(root).as_posix()) as parent:
                fd = os.open(cached.name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent)
            with os.fdopen(fd, 'rb') as fh:
                header = fh.read(16)
                payload = fh.read(LIMIT + 1)
            if len(header) != 16 or header[:4] != importlib.util.MAGIC_NUMBER:
                continue  # Python will recompile an invalid/mismatched cache header.
            flags = int.from_bytes(header[4:8], 'little')
            if flags == 0:
                stamp, size = struct.unpack('<II', header[8:16])
                reusable = stamp == ((info['mtime_ns']//1000000000) & 0xffffffff) and size == len(source)
            elif flags in (1, 3):
                reusable = flags == 1 or header[8:16] == importlib.util.source_hash(source)
            else:
                return False
            if reusable:
                # Marshal's reference flags depend on object lifetimes; raw byte
                # equality is not reliable. Decode/compare ONLY as nobody in a
                # bounded child; never unmarshal untrusted cache data as root.
                pairs.append([base64.b64encode(marshal.dumps(code)).decode(), base64.b64encode(payload).decode()])
        if not pairs:
            return True
        script = ("import resource,json,base64,marshal,sys;"
                  "resource.setrlimit(resource.RLIMIT_AS,(100663296,100663296));"
                  "resource.setrlimit(resource.RLIMIT_CPU,(2,2));"
                  "pairs=json.load(sys.stdin);"
                  "ok=all(marshal.loads(base64.b64decode(a))==marshal.loads(base64.b64decode(b)) for a,b in pairs);"
                  "print('OK' if ok else 'MISMATCH')")
        command = ['/usr/bin/python3', '-I', '-c', script]
        if os.geteuid() == 0:
            command = [shutil.which('runuser') or '/usr/sbin/runuser', '-u', 'nobody', '--', *command]
        result = subprocess.run(command, input=json.dumps(pairs), capture_output=True, text=True, timeout=6, cwd='/',
                                env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})
        return result.returncode == 0 and result.stdout.strip() == 'OK'
    except (OSError, SyntaxError, ValueError, subprocess.TimeoutExpired):
        return False


@contextlib.contextmanager
def activation_lock(group):
    with (directory(group)/'activation.lock').open('a') as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        yield


def activation(group, invocation=None):
    if invocation is None:
        pointer = read_json(directory(group)/'active.json')
        invocation = pointer.get('invocation', '')
    if not re.fullmatch('[a-f0-9]{32}', invocation):
        return {}
    return read_json(directory(group)/('activation-'+invocation+'.json'))


def record_activation(group, bootstrap=False):
    # Separate lock: restore() holds agent.lock while systemctl start runs this
    # ExecStartPre hook. Taking agent.lock here would deadlock service startup.
    init()
    with activation_lock(group):
        state = next(iter(service_state(group).values()))
        invocation = state.get('InvocationID', '')
        if not re.fullmatch('[a-f0-9]{32}', invocation):
            return
        if activation(group, invocation):
            return
        files = read_files(group)
        if ('app.py' if group == 'web' else 'challenge.py') not in files:
            return
        if digest(read_files(group)) != digest(files):
            return
        mono, wall = time.monotonic(), time.time()
        if bootstrap:
            if state.get('ActiveState') != 'active' or int(state.get('MainPID', 0)) <= 0:
                return
            started = int(state.get('ExecMainStartTimestampMonotonic', 0))/1000000
            if not started or any(v['ctime_ns']/1e9 > wall-(mono-started)-2 for v in files.values()):
                return  # Already edited since startup: the loaded code is unknown.
            mono = started
        else:
            if state.get('ActiveState') not in ('activating', 'reloading'):
                return
        stable = next(iter(service_state(group).values()))
        if stable.get('InvocationID') != invocation:
            return
        value = {'invocation': invocation, 'digest': digest(files), 'at': wall, 'monotonic': mono,
                 'boot_id': Path('/proc/sys/kernel/random/boot_id').read_text().strip(),
                 'cache_verified': bytecode_consistent(group, files),
                 'ctimes': {name: info['ctime_ns'] for name, info in files.items()},
                 'source': 'unchanged_since_start' if bootstrap else 'before_start'}
        write_json(directory(group)/('activation-'+invocation+'.json'), value)
        write_json(directory(group)/'active.json', {'invocation': invocation})


def taint_activation(group):
    with activation_lock(group):
        value = activation(group)
        if value and not value.get('tainted_mono'):
            files = read_files(group)
            if digest(files) == value['digest'] and {n: v['ctime_ns'] for n,v in files.items()} == value.get('ctimes'):
                return  # Queued inotify events from before the recorded startup.
            # Filesystem events may have queued while a restore held agent.lock.
            # Do not retrospectively attribute any unprocessed request after an
            # edit to the old source. Earlier already-linked evidence is retained.
            value['tainted_mono'] = value['monotonic']
            write_json(directory(group)/('activation-'+value['invocation']+'.json'), value)


def refresh_quality(group):
    path = directory(group)/'quality.json'
    state = read_json(path)
    static = state.setdefault('static', {})
    dynamic = state.setdefault('dynamic', {})
    for meta in index(group)[:60]:
        if meta['digest'] not in static:
            static[meta['digest']] = quality.inspect(load(group, meta['version'])['files'], group)
    record_activation(group, bootstrap=True)
    cursor = state.get('journal_cursor')
    args = ['journalctl', '-u', GROUPS[group][1][0], '--no-pager', '-o', 'json', '-n', '200']
    if cursor:
        args += ['--after-cursor', cursor]
    proc = subprocess.run(args, capture_output=True, text=True, timeout=5)
    if proc.returncode:
        proc = subprocess.run(args[:8], capture_output=True, text=True, timeout=5)
    records = []
    for line in proc.stdout.splitlines():
        try:
            records.append(json.loads(line))
        except ValueError:
            continue
    if records:
        state['journal_cursor'] = records[-1].get('__CURSOR', cursor)
    current = next(iter(service_state(group).values()))
    for error in quality.runtime_issue(records, GROUPS[group][0]):
        if error['invocation'] == current.get('InvocationID'):
            state['current_issue'] = error
        act = activation(group, error.get('invocation') or '')
        if quality.can_link(act, invocation=error['invocation'], boot_id=error['boot_id'], monotonic=error['monotonic']):
            dynamic[act['digest']] = {**error, 'source': 'application_log'}
    if state.get('current_issue', {}).get('invocation') != current.get('InvocationID'):
        state.pop('current_issue', None)
    write_json(path, state)


def assessed(group):
    value = read_json(directory(group)/'quality.json')
    rows = []
    for meta in index(group):
        q = quality.describe(meta, value.get('static', {}).get(meta['digest'], {}),
                             value.get('dynamic', {}).get(meta['digest']))
        rows.append({**meta, 'quality': q})
    act = activation(group)
    current = next(iter(service_state(group).values()))
    identity_matches = act.get('invocation') == current.get('InvocationID') and bool(act)
    good = [v for v in rows if v['quality']['status'] == 'good']
    best = max(good, key=lambda v: v['quality'].get('at', v.get('verified_at') or 0), default=None)
    visible = rows[:60]
    if best and best not in visible:
        visible.append(best)
    return {'versions': visible, 'services': {GROUPS[group][1][0]: current},
            'last_good': best['version'] if best else None,
            'activation': {'known': identity_matches and bool(act.get('cache_verified')) and not act.get('tainted_mono'),
                           'invocation': current.get('InvocationID'),
                           'digest': act.get('digest') if identity_matches else None,
                           'edited_after_start': bool(identity_matches and act.get('tainted_mono'))},
            'current_issue': value.get('current_issue'), 'last_checker': value.get('last_checker'),
            'checker_tasks': value.get('checker_tasks', {}), 'checker_tick': value.get('checker_tick')}


def observe_checks(req):
    began = time.monotonic()
    observations = req.get('events')
    if not isinstance(observations, list) or len(observations) > 200:
        raise ValueError('Invalid evidence batch')
    for group in GROUPS:
        events = [e for e in observations if e.get('group') == group]
        if not events:
            continue
        state_path = directory(group)/'quality.json'
        state = read_json(state_path)
        if state.get('source_id') != req.get('source_id'):
            state.update(source_id=req.get('source_id'), last_event_id=0, passing={}, checker_tasks={}, checker_tick=None)
        act = activation(group)
        current = next(iter(service_state(group).values()))
        dynamic = state.setdefault('dynamic', {})
        if act:
            files = read_files(group)
            if digest(files) != act['digest'] or {n: v['ctime_ns'] for n,v in files.items()} != act.get('ctimes'):
                taint_activation(group)
                act = activation(group)
        for item in sorted(events, key=lambda x: x['id']):
            if type(item.get('id')) is not int or item['id'] <= state.get('last_event_id', 0):
                continue
            state['last_event_id'] = item['id']
            state['last_checker'] = {k: item.get(k) for k in ('id', 'task', 'tick', 'status', 'finished_at')}
            if state.get('checker_tick') != item.get('tick'):
                state.update(checker_tick=item.get('tick'), checker_tasks={})
            state.setdefault('checker_tasks', {})[item['task']] = item.get('status')
            sample = {'source_now': req.get('source_now', 0), 'group': group,
                      'delivery_bound': req.get('delivery_bound', 120)}
            if current.get('ActiveState') != 'active' or act.get('invocation') != current.get('InvocationID'):
                continue
            if time.monotonic()-began > 25 or not quality.accept_check(act, sample, time.monotonic(), item):
                continue
            if item.get('status') != 101:
                continue  # Network/timeouts alone never label a code version bad.
            bucket = state.setdefault('passing', {})
            key = act['invocation'] + ':' + str(item['tick'])
            passed = bucket.setdefault(key, {})
            passed[item['task']] = item
            bucket_keys = list(bucket)
            for old in bucket_keys[:-3]:
                del bucket[old]
            if set(passed) >= quality.TASKS[group]:
                stamps = [e['started_at'] for e in passed.values()]
                if max(stamps)-min(stamps) > 60:
                    continue
                old = dynamic.get(act['digest'], {})
                if old.get('status') != 'bad':
                    dynamic[act['digest']] = {'status': 'good', 'source': 'scheduled_checker',
                        'at': item['finished_at'], 'tick': item['tick'], 'invocation': act['invocation'],
                        'tasks': sorted(passed), 'reason': 'CHECK chức năng theo lịch đã UP trên đúng code đã nạp.'}
        write_json(state_path, state)
    return {'ok': True}


def load(group, version):
    if not isinstance(version, str) or not VERSION.fullmatch(version):
        raise ValueError('Invalid version')
    with gzip.open(directory(group) / (version + '.json.gz'), 'rb') as fh:
        data = fh.read(LIMIT * 2 + 1)
    if len(data) > LIMIT * 2:
        raise ValueError('Invalid snapshot size')
    value = json.loads(data)
    if value['group'] != group or value['version'] != version or digest(value['files']) != value['digest']:
        raise ValueError('Snapshot integrity failure')
    return value


def capture(group, reason='change'):
    files = read_files(group)
    sha = digest(files)
    rows = index(group)
    if rows and rows[0]['digest'] == sha:
        return rows[0]
    if shutil.disk_usage(STORE).free < 256 * 1024 * 1024:
        raise ValueError('Snapshot stopped: less than 256 MiB free; existing versions retained')
    # Check a second reading to reject mixed snapshots across multi-file saves.
    if digest(read_files(group)) != sha:
        raise ValueError('Code changing; retry snapshot')
    old = load(group, rows[0]['version'])['files'] if rows else {}
    changed = [{'path': k, 'change': 'added' if k not in old else 'deleted' if k not in files else 'modified'}
               for k in sorted(set(old) | set(files))
               if (old.get(k, {}).get('sha'), old.get(k, {}).get('mode'), old.get(k, {}).get('uid'), old.get(k, {}).get('gid'))
               != (files.get(k, {}).get('sha'), files.get(k, {}).get('mode'), files.get(k, {}).get('uid'), files.get(k, {}).get('gid'))]
    now = time.time()
    version = time.strftime('%Y%m%dT%H%M%S', time.gmtime(now)) + f'{int(now % 1 * 1000000):06d}Z-' + sha[:12]
    meta = {'version': version, 'at': now, 'digest': sha, 'reason': reason, 'changed': changed,
            'verified_at': None, 'services': service_state(group)}
    snap = {**meta, 'group': group, 'files': files}
    path = directory(group) / (version + '.json.gz')
    with gzip.open(path, 'wb') as fh:
        fh.write(json.dumps(snap).encode())
    os.chmod(path, 0o600)
    write_json(directory(group) / 'index.json', [meta, *rows])
    audit('snapshot', group=group, version=version, changed=changed)
    return meta


def validate_files(group, files, syntax=True):
    if not isinstance(files, dict) or len(files) > 2000:
        raise ValueError('Invalid snapshot')
    total = 0
    for name, info in files.items():
        if not valid_path(name):
            raise ValueError('Unsafe snapshot path')
        data = base64.b64decode(info['data'], validate=True)
        total += len(data)
        if total > LIMIT or hashlib.sha256(data).hexdigest() != info['sha']:
            raise ValueError('Snapshot integrity failure')
        if syntax and name.endswith('.py'):
            # Compilation only; never import/execute team code with root privileges.
            compile(data, name, 'exec')
    required = 'app.py' if group == 'web' else 'challenge.py'
    if syntax and required not in files:
        raise ValueError('Required code missing')
    if syntax and group == 'web' and b'serve_pools' not in base64.b64decode(files['app.py']['data']):
        raise ValueError('Snapshot would remove reserved checker pools')


def apply(group, files, syntax=True):
    validate_files(group, files, syntax=syntax)
    root = Path(GROUPS[group][0])
    if root.is_symlink():
        raise ValueError('Code directory is a symlink')
    root.mkdir(parents=True, exist_ok=True)
    current = read_files(group)
    # Service account may edit source; refuse any symlinked parent, never tar-extract.
    for name in set(current) | set(files):
        p = root / name
        for parent in [p, *p.parents]:
            if parent == root:
                break
            if parent.is_symlink():
                raise ValueError('Symlink in restore destination')
    for name, info in files.items():
        with parent_fd(root, name, create=True, owner=(info['uid'], info['gid'])) as parent:
            tmp = '.recovery-' + secrets.token_hex(12)
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
            try:
                with os.fdopen(fd, 'wb') as fh:
                    fh.write(base64.b64decode(info['data'], validate=True))
                    fh.flush()
                    os.fchown(fh.fileno(), info['uid'], info['gid'])
                    os.fchmod(fh.fileno(), info['mode'] & 0o777)
                    os.fsync(fh.fileno())
                os.replace(tmp, PurePosixPath(name).name, src_dir_fd=parent, dst_dir_fd=parent)
            finally:
                try:
                    os.unlink(tmp, dir_fd=parent)
                except FileNotFoundError:
                    pass
    for name in current.keys() - files.keys():
        with parent_fd(root, name) as parent:
            os.unlink(PurePosixPath(name).name, dir_fd=parent)
    # Stale timestamp/size-valid bytecode must not mask the restored source.
    for p in root.rglob('*.pyc'):
        if not p.is_symlink() and '__pycache__' in p.parts:
            with parent_fd(root, p.relative_to(root).as_posix()) as parent:
                os.unlink(p.name, dir_fd=parent)


def systemctl(action, group):
    subprocess.run(['systemctl', action, *GROUPS[group][1]], check=True, capture_output=True, timeout=25)


def ready(group):
    states = service_state(group)
    if not all(v.get('ActiveState') == 'active' for v in states.values()):
        return False
    # Crypto binds to the internal team address, not loopback. Inspect listeners
    # instead of spending a player/checker connection on readiness probes.
    proc = subprocess.run(['ss', '-H', '-ltn'], capture_output=True, text=True, timeout=3)
    ports = {int(line.split()[3].rsplit(':', 1)[1]) for line in proc.stdout.splitlines()
             if len(line.split()) >= 4 and line.split()[3].rsplit(':', 1)[1].isdigit()}
    return set(GROUPS[group][2]) <= ports


def restore(group, version):
    target = load(group, version)
    validate_files(group, target['files'])
    q = quality.describe(target, quality.inspect(target['files'], group),
                         read_json(directory(group)/'quality.json').get('dynamic', {}).get(target['digest']))
    if q['status'] == 'bad':
        raise ValueError('Phiên bản có lỗi xác định; chọn phiên bản khác.')
    previous = capture(group, 'before_restore')
    preimage = load(group, previous['version'])
    write_json(directory(group) / 'undo.json', {'previous': previous['version'], 'target': version})
    # Always retain the preimage even if post-restore validation fails.
    audit('restore_started', group=group, target=version, previous=previous['version'])
    try:
        systemctl('stop', group)
        apply(group, target['files'])
        systemctl('reset-failed', group)
        systemctl('start', group)
        for _ in range(30):
            if ready(group):
                break
            time.sleep(.2)
        else:
            raise ValueError('Service not ready after restore')
        after = capture(group, 'restored')
        result = {'ok': True, 'group': group, 'target': version, 'previous': previous['version'], 'current': after['version']}
    except Exception as exc:
        # Revert source on failed activation. Never revert a flag/database/key file.
        reverted = False
        try:
            systemctl('stop', group)
            apply(group, preimage['files'], syntax=False)
            systemctl('reset-failed', group)
            systemctl('start', group)
            reverted = True
        except Exception:
            pass
        result = {'ok': False, 'group': group, 'target': version, 'previous': previous['version'],
                  'error': type(exc).__name__, 'preimage_restored': reverted}
    audit('restore_finished', **result)
    return result


def mark(group, version):
    # Caller verifies functional CHECK, and code must stay stable during that CHECK.
    rows = index(group)
    if not rows or rows[0]['version'] != version or digest(read_files(group)) != rows[0]['digest']:
        raise ValueError('Code changed during verification')
    rows[0]['verified_at'] = time.time()
    write_json(directory(group) / 'index.json', rows)
    audit('verified', group=group, version=version)
    return {'ok': True}


def undo(group):
    previous = json.loads((directory(group) / 'undo.json').read_text())['previous']
    preimage = load(group, previous)
    systemctl('stop', group)
    apply(group, preimage['files'], syntax=False)
    try:
        systemctl('reset-failed', group)
        systemctl('start', group)
    except Exception:
        pass  # The original broken code is still retained/restored for inspection.
    capture(group, 'undo_failed_verification')
    result = {'source_reverted': True, 'service_ready': ready(group), 'previous': previous}
    audit('verification_failed_undo', group=group, **result)
    return result


def dispatch(req):
    group = req.get('group')
    action = req.get('action')
    if action == 'status':
        errors = {}
        for g in GROUPS:
            try:
                errors[g] = (STORE / (g + '-error.txt')).read_text()
            except FileNotFoundError:
                pass
        return {'groups': {g: assessed(g) for g in GROUPS},
                'errors': errors, 'disk_free': shutil.disk_usage(STORE).free}
    if action == 'observe':
        return observe_checks(req)
    if action == 'audit':
        offset = req.get('offset', 0)
        if type(offset) is not int or offset < 0:
            raise ValueError('Invalid audit cursor')
        with (STORE / 'audit.jsonl').open('rb') as fh:
            fh.seek(offset)
            data = fh.read(262144)
        return {'blob': base64.b64encode(data).decode(), 'next': offset + len(data)}
    if group not in GROUPS:
        raise ValueError('Unknown service')
    if action == 'capture':
        return capture(group, req.get('reason', 'manual'))
    if action == 'export':
        load(group, req.get('version'))
        data = (directory(group) / (req['version'] + '.json.gz')).read_bytes()
        return {'blob': base64.b64encode(data).decode()}
    if action == 'restore':
        return restore(group, req.get('version'))
    if action == 'undo':
        return undo(group)
    if action == 'verify':
        return mark(group, req.get('version'))
    raise ValueError('Unknown recovery action')


def file_events():
    """Log write/rename/delete events; stable content snapshots are debounced separately."""
    try:
        libc = ctypes.CDLL(None, use_errno=True)
        fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
        if fd < 0:
            raise OSError(ctypes.get_errno(), 'inotify_init1')
        watches = {}
        mask = 0x00000002 | 0x00000004 | 0x00000008 | 0x00000040 | 0x00000080 | 0x00000100 | 0x00000200 | 0x00000400 | 0x00000800
        def add_tree(path):
            if not path.is_dir() or path.is_symlink():
                return
            for folder, dirs, _ in os.walk(path, followlinks=False):
                dirs[:] = [d for d in dirs if not d.startswith('.') and d not in ('__pycache__', 'venv', 'node_modules') and not d.endswith('.bak') and not (Path(folder)/d).is_symlink()]
                wd = libc.inotify_add_watch(fd, os.fsencode(folder), mask)
                if wd >= 0:
                    watches[wd] = Path(folder)
        for root, _, _ in GROUPS.values():
            add_tree(Path(root))
            parent = Path(root).parent
            wd = libc.inotify_add_watch(fd, os.fsencode(parent), mask)
            if wd >= 0:
                watches[wd] = parent
        while True:
            if not select.select([fd], [], [], 2)[0]:
                continue
            data = os.read(fd, 65536)
            pos = 0
            while pos + 16 <= len(data):
                wd, flags, cookie, length = struct.unpack_from('iIII', data, pos)
                name = os.fsdecode(data[pos+16:pos+16+length].split(b'\0')[0])
                pos += 16 + length
                if flags & 0x00004000:
                    with locked():
                        audit('file_events_overflow', message='Some filesystem events lost; periodic snapshots still enabled')
                    continue
                folder = watches.get(wd)
                if folder is None:
                    continue
                path = folder / name
                if flags & 0x40000000 and flags & (0x100 | 0x80):
                    add_tree(path)
                for group, (root, _, _) in GROUPS.items():
                    try:
                        rel = path.relative_to(root).as_posix()
                    except ValueError:
                        continue
                    if valid_path(rel):
                        with locked():
                            audit('file_event', group=group, path=rel, mask=flags, rename_cookie=cookie)
                            taint_activation(group)
                    break
    except Exception as exc:
        with locked():
            audit('file_event_watcher_failed', message=type(exc).__name__, fallback='3-second stable snapshots')


def watch():
    init()
    threading.Thread(target=file_events, daemon=True).start()
    last = {}
    while True:
        for group in GROUPS:
            try:
                with locked():
                    capture(group)
                    if time.monotonic() - last.get(group + '_quality_at', 0) > 12:
                        refresh_quality(group)
                        last[group + '_quality_at'] = time.monotonic()
                    (STORE / (group + '-error.txt')).unlink(missing_ok=True)
                    state = service_state(group)
                    if last.get(group) != state:
                        audit('service_state', group=group, services=state)
                        # Persist unit diagnostics privately; never return raw unit logs to the UI.
                        path = STORE / 'unit-logs' / group
                        path.mkdir(mode=0o700, parents=True, exist_ok=True)
                        args = ['journalctl', '--no-pager', '-n', '60', '-o', 'json']
                        for unit in GROUPS[group][1]:
                            args += ['-u', unit]
                        journal = subprocess.run(args, capture_output=True, timeout=5).stdout
                        if shutil.disk_usage(STORE).free >= 256 * 1024 * 1024:
                            (path / (str(time.time_ns()) + '.jsonl')).write_bytes(journal)
                            audit('unit_journal', group=group, blob=base64.b64encode(journal).decode())
                        last[group] = state
            except Exception as exc:
                # Repeated syntax errors can still be captured; moving/partial files retry later.
                message = type(exc).__name__ + ': ' + str(exc)
                if last.get(group + '_error') != message:
                    with locked():
                        audit('capture_error', group=group, message=message[:160])
                        (STORE / (group + '-error.txt')).write_text(message[:200])
                    last[group + '_error'] = message
        time.sleep(3)


def main():
    os.umask(0o077)
    if len(sys.argv) == 3 and sys.argv[1] == 'activation' and sys.argv[2] in GROUPS:
        try:
            record_activation(sys.argv[2])
            return 0
        except Exception:
            return 1  # ExecStartPre uses '-' so recording never blocks startup.
    if sys.argv[1:] == ['watch']:
        return watch()
    try:
        req = json.loads(sys.stdin.buffer.read(262145))
        with locked(blocking=req.get('action') != 'observe'):
            result = dispatch(req)
        print(json.dumps(result))
    except Exception as exc:
        print(json.dumps({'error': type(exc).__name__ + ': ' + str(exc)[:160]}))
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

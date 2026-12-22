"""Conservative, passive version assessment. Never executes team code or checks services."""
import ast
import base64
import re

TASKS = {'web': {'idor', 'sqli', 'upload', 'jwt', 'backup'},
         'curveball': {'curveball'}, 'padding_oracle': {'padding_oracle'}, 'ecdsa_nonce': {'ecdsa_nonce'}}


def exits(block):
    """Conservative normal-path return coverage; loops/try are intentionally unknown."""
    for node in block:
        if isinstance(node, (ast.Return, ast.Raise)):
            return True
        if isinstance(node, ast.If) and exits(node.body) and exits(node.orelse):
            return True
        if isinstance(node, (ast.With, ast.AsyncWith)) and exits(node.body):
            return True
    return False


def inspect(files, group=None):
    issues = []
    if group:
        required = 'app.py' if group == 'web' else 'challenge.py'
        if required not in files:
            issues.append({'kind': 'missing_main', 'severity': 'bad', 'file': required,
                           'line': None, 'reason': 'Thiếu file chạy chính của dịch vụ.'})
    for name, info in sorted(files.items()):
        if not name.endswith('.py'):
            continue
        try:
            tree = ast.parse(base64.b64decode(info['data'], validate=True), filename=name)
        except SyntaxError as exc:
            issues.append({'kind': 'syntax', 'severity': 'bad', 'file': name,
                           'line': exc.lineno, 'reason': type(exc).__name__ + ': ' + exc.msg})
            continue
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            routed = any(isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute)
                         and isinstance(d.func.value, ast.Name) and d.func.value.id in ('app', 'bp', 'blueprint')
                         and d.func.attr in ('route', 'get', 'post', 'put', 'patch', 'delete') for d in node.decorator_list)
            # Complex control flow is not a proof of an invalid response.
            complex_flow = any(isinstance(n, (ast.Try, ast.For, ast.While, ast.AsyncFor, ast.Match))
                               for n in ast.walk(node))
            if routed and not complex_flow and not exits(node.body):
                issues.append({'kind': 'missing_return', 'severity': 'warning', 'file': name,
                               'line': node.lineno, 'function': node.name,
                               'reason': 'Hàm route có nhánh có thể kết thúc mà không return phản hồi.'})
    return {'status': 'bad' if any(x['severity'] == 'bad' for x in issues) else 'warning' if issues else 'unknown',
            'issues': issues[:40]}


def runtime_issue(records, root):
    """Return safe error descriptors only. Never publish traceback lines/secrets."""
    found = []
    current_file, current_line = None, None
    for record in records:
        message = record.get('MESSAGE', '')
        if not isinstance(message, str):
            continue
        if message.startswith('Traceback'):
            current_file, current_line = None, None
        frame = re.search(r'File "(' + re.escape(root) + r'/[^"\n]+\.py)", line (\d+)', message)
        if frame:
            current_file, current_line = frame[1][len(root)+1:], int(frame[2])
        view = re.search(r"The view function for '([A-Za-z0-9_.]+)' did not return a valid response", message)
        exception = re.match(r'^(SyntaxError|IndentationError|TabError|NameError|TypeError|AttributeError):', message)
        if not view and not (exception and current_file):
            continue
        found.append({'status': 'bad', 'kind': 'application_error',
                      'reason': ('Hàm ' + view[1] + ' không return phản hồi hợp lệ.') if view else exception[1] + ' trong code ứng dụng.',
                      'function': view[1] if view else None, 'file': current_file, 'line': current_line,
                      'invocation': record.get('_SYSTEMD_INVOCATION_ID'),
                      'boot_id': record.get('_BOOT_ID'),
                      'monotonic': int(record.get('__MONOTONIC_TIMESTAMP', 0)) / 1000000,
                      'at': int(record.get('__REALTIME_TIMESTAMP', 0)) / 1000000})
    return found


def can_link(activation, *, invocation, boot_id, monotonic):
    return bool(activation and activation.get('cache_verified')
                and invocation == activation.get('invocation') and boot_id == activation.get('boot_id')
                and monotonic >= activation.get('monotonic', float('inf'))
                and (not activation.get('tainted_mono') or monotonic < activation['tainted_mono']))


def accept_check(activation, sample, now_mono, observation):
    """Clock-independent age bounds: source->agent delivery is bounded by 90 s.

    Unlike comparing wall clocks on different VMs, this cannot mistake a stale
    pre-restart request for a check of the new code. Caller rejects older batches.
    """
    if not activation or not activation.get('cache_verified') or activation.get('tainted_mono'):
        return False
    age = sample.get('source_now', 0) - observation.get('started_at', 0)
    elapsed = observation.get('duration_ms', -1) / 1000
    if age < 0 or elapsed < 0 or elapsed > age + 2 or age > 900:
        return False
    if now_mono - activation.get('monotonic', now_mono) <= age + max(90, sample.get('delivery_bound', 90)):
        return False
    return observation.get('task') in TASKS.get(sample['group'], ())


def describe(meta, static, dynamic=None):
    """Do not let later UP erase a confirmed error for identical code."""
    dynamic = dynamic or {}
    if static.get('status') == 'bad':
        return {'status': 'bad', 'reason': 'Có lỗi cú pháp Python.', 'issues': static['issues'], 'source': 'syntax'}
    if dynamic.get('status') == 'bad':
        return {**dynamic, 'issues': static.get('issues', [])}
    if static.get('status') == 'warning':
        return {'status': 'warning', 'reason': 'Có nhánh route cần kiểm tra return.',
                'issues': static['issues'], 'source': 'static_warning', 'last_pass': dynamic.get('last_pass')}
    if dynamic.get('status') == 'good':
        return {**dynamic, 'issues': []}
    if meta.get('verified_at'):
        return {'status': 'good', 'at': meta['verified_at'], 'source': 'legacy_functional', 'issues': [],
                'reason': 'Đã kiểm tra chức năng trước đây; không khẳng định đây là code tiến trình hiện tại.'}
    return {'status': 'unknown', 'issues': [], 'reason': 'Chưa đủ bằng chứng gắn CHECK thành công với code đã nạp.'}

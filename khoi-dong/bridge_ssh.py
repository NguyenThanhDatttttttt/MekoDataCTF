"""Prepare OpenSSH files for the Linux bridge, even when the host is Windows."""
import os
from hashlib import sha256
from pathlib import Path
import re
from tempfile import NamedTemporaryFile


def prepare_pool(config, key_source, runtime, state, *, strict=True):
    config = Path(config).resolve()
    pool = sha256(config.as_posix().encode('utf-8')).hexdigest()[:24]
    return prepare(config, key_source, runtime / pool, state / pool / 'known-hosts', strict=strict)


def find_host_key(config, home=None):
    """Find the pool key on the host, including configs copied from Windows."""
    override = os.environ.get('MEKO_BRIDGE_SSH_KEY', '').strip()
    if override:
        key = Path(override).expanduser()
        if not key.is_file():
            raise ValueError(f'MEKO_BRIDGE_SSH_KEY does not point to a file: {key}')
        return key

    home = Path(home or Path.home())
    for line in Path(config).read_text(encoding='utf-8').splitlines():
        match = re.match(r'^\s*IdentityFile\s+(.+?)\s*$', line, re.IGNORECASE)
        if not match:
            continue
        identity = match.group(1).strip().strip('"\'')
        native = Path(identity).expanduser()
        candidates = [native, home / '.ssh' / identity.replace('\\', '/').rsplit('/', 1)[-1]]
        for candidate in candidates:
            if candidate.is_file():
                return candidate
    raise ValueError('Không tìm thấy SSH key của pool. Đặt MEKO_BRIDGE_SSH_KEY hoặc cài key trong ~/.ssh.')


def prepare_host_pool(config, runtime, state, *, strict=True, home=None):
    key = find_host_key(config, home=home)
    return prepare_pool(config, key, runtime, state, strict=strict)


def _write_private(path, content):
    with NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        staged = Path(temporary.name)
        try:
            temporary.write(content)
            temporary.close()
            os.chmod(staged, 0o600)
            os.replace(staged, path)
        finally:
            staged.unlink(missing_ok=True)


def prepare(config, key_source, directory, known_hosts=None, *, strict=False):
    key = key_source.read_bytes()
    if not key.lstrip().startswith(b'-----BEGIN '):
        raise ValueError('Chưa gắn SSH key hợp lệ cho bridge. Đặt MEKO_BRIDGE_SSH_KEY rồi chạy lại Docker Compose.')
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    config_path = Path(config)
    key_path = directory / 'identity'
    known_hosts = known_hosts or directory / 'known_hosts'
    bridge_config = directory / 'config'
    _write_private(key_path, key)
    original = config_path.with_name('known-hosts')
    if (strict and original.is_file()) or not known_hosts.exists():
        known_hosts.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        _write_private(known_hosts, original.read_bytes() if original.is_file() else b'')

    options = {'identityfile': key_path, 'userknownhostsfile': known_hosts}
    if strict:
        options.update(stricthostkeychecking='yes', identitiesonly='yes')
    rendered = []
    for line in config_path.read_text(encoding='utf-8').splitlines():
        directive = re.match(r'^\s*([\w]+)(?:\s|=)', line)
        name = directive.group(1).lower() if directive else ''
        if name in options:
            rendered.append(f'    {name} "{options[name]}"')
        else:
            rendered.append(line)
    # The defaults also cover host entries whose source config omits these directives.
    rendered.append('Host *')
    rendered.extend(f'    {name} "{value}"' for name, value in options.items())
    rendered.append('')
    _write_private(bridge_config, '\n'.join(rendered).encode('utf-8'))
    return bridge_config

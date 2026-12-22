import os
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from unittest import TestCase, mock

import bridge_ssh
import host_bridge
import install_bridge
import meko


class LinuxStartupTests(TestCase):
    def test_linux_autostart_writes_quoted_desktop_command(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp) / 'home with spaces'
            home.mkdir()
            bridge = PurePosixPath('/source tree/host_bridge.py')
            with mock.patch.object(install_bridge.Path, 'home', return_value=home), \
                    mock.patch.object(install_bridge.procs, 'IS_WINDOWS', False), \
                    mock.patch.object(install_bridge.procs, 'python_exe', return_value='/usr/bin/python3'), \
                    mock.patch.object(install_bridge, 'BRIDGE', bridge), \
                    mock.patch.object(install_bridge.procs, 'spawn_background') as spawn:
                install_bridge.install()
            desktop = home / '.config/autostart/mekodata-bridge.desktop'
            content = desktop.read_text(encoding='utf-8')
            self.assertIn(f'Exec="/usr/bin/python3" "{bridge}"', content)
            self.assertTrue(desktop.exists())
            spawn.assert_called_once()


class BridgeAndGatewayTests(TestCase):
    def test_gateway_start_uses_linux_prepared_config_and_expected_forward(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            config_path = root / 'ssh' / 'config'
            c = {'ROOT': str(root), 'SSH_CONFIG': str(root / 'management-config'), 'GATEWAY_HOP': 'checker'}
            row = {'local': 20001, 'ip': '10.90.0.11', 'port': 80, 'team': 'team1', 'lab': 'full_rounds'}
            with mock.patch.object(meko, 'LOG_DIR', root / 'logs'), \
                    mock.patch.object(meko, 'GATEWAY_LOG', root / 'logs' / 'gateway.log'), \
                    mock.patch.object(meko, 'GATEWAY_PID', root / 'logs' / 'gateway.pid'), \
                    mock.patch.object(meko, '_gateway_pid', side_effect=[None, 321]), \
                    mock.patch.object(meko, 'gateway_forwards', return_value=([row], ['-L', '10.13.0.5:20001:10.90.0.11:80'])), \
                    mock.patch.object(meko, 'ssh_config_path', return_value=str(config_path)), \
                    mock.patch.object(meko, 'gateway_bind_display', return_value=('10.13.0.5', '10.13.0.5')), \
                    mock.patch.object(meko.procs, 'spawn_background', return_value=mock.Mock(pid=321)) as spawn, \
                    mock.patch.object(meko.time, 'sleep'):
                result = meko.gateway_start(c)
            args = spawn.call_args.args[0]
            self.assertEqual(result, 'Đã bật gateway (1 cổng) ở 10.13.0.5.')
            self.assertEqual(args[:5], ['ssh', '-F', str(config_path), '-N', '-o'])
            self.assertIn('-L', args)
            self.assertEqual(args[-1], 'checker')

    def test_host_token_is_created_with_private_permissions(self):
        with TemporaryDirectory() as tmp:
            token_file = Path(tmp) / 'backend' / '.host-bridge-token'
            with mock.patch.object(host_bridge, 'TOKEN_FILE', token_file), \
                    mock.patch.object(host_bridge, 'COMPOSE_MODE', False):
                value = host_bridge.token()
            self.assertEqual(len(value), 48)
            if os.name != 'nt':
                self.assertEqual(token_file.stat().st_mode & 0o777, 0o600)

    def test_host_key_discovery_finds_linux_home_key_for_windows_config(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            config = root / 'management-config'
            config.write_text('Host checker\n  IdentityFile "C:/Users/Lab User/.ssh/pool-key"\n',
                              encoding='utf-8')
            key = root / '.ssh' / 'pool-key'
            key.parent.mkdir()
            key.write_text('-----BEGIN FIXTURE-----\n', encoding='ascii')
            with mock.patch.dict(os.environ, {'MEKO_BRIDGE_SSH_KEY': ''}):
                self.assertEqual(bridge_ssh.find_host_key(config, home=root), key)

    def test_host_pool_config_replaces_windows_key_and_known_hosts_paths(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            config = root / 'management-config'
            config.write_text('Host checker\n  IdentityFile "C:/Users/Lab User/.ssh/pool-key"\n'
                              '  UserKnownHostsFile "C:/Users/Lab User/known-hosts"\n', encoding='utf-8')
            (root / 'known-hosts').write_text('fixture-host-key\n', encoding='utf-8')
            key = root / '.ssh' / 'pool-key'
            key.parent.mkdir()
            key.write_bytes(b'-----BEGIN FIXTURE-----\n')
            runtime, state_dir = root / 'runtime', root / 'state'
            with mock.patch.dict(os.environ, {'MEKO_BRIDGE_SSH_KEY': ''}):
                rendered_path = bridge_ssh.prepare_host_pool(config, runtime, state_dir, home=root)
            rendered = rendered_path.read_text(encoding='utf-8')
            self.assertIn('stricthostkeychecking "yes"', rendered)
            self.assertIn(str(runtime / rendered_path.parent.name / 'identity'), rendered)
            self.assertNotIn('C:/Users', rendered)
            self.assertEqual((state_dir / rendered_path.parent.name / 'known-hosts').read_text(),
                             'fixture-host-key\n')

    def test_compose_bridge_listens_on_all_container_interfaces(self):
        with mock.patch.object(host_bridge, 'COMPOSE_MODE', True):
            self.assertEqual(host_bridge.listen_host(), '0.0.0.0')

    def test_linux_host_bridge_binds_docker_gateway_address(self):
        result = mock.Mock(returncode=0, stdout='172.17.0.1\n')
        with mock.patch.object(host_bridge, 'COMPOSE_MODE', False), \
                mock.patch.object(host_bridge.sys, 'platform', 'linux'), \
                mock.patch.object(host_bridge, 'run', return_value=result):
            self.assertEqual(host_bridge.listen_host(), '172.17.0.1')

    def test_bridge_bind_can_be_overridden(self):
        with mock.patch.dict(os.environ, {'MEKO_BRIDGE_BIND': '192.0.2.10'}), \
                mock.patch.object(host_bridge, 'COMPOSE_MODE', False), \
                mock.patch.object(host_bridge.sys, 'platform', 'linux'), \
                mock.patch.object(host_bridge, 'run') as run:
            self.assertEqual(host_bridge.listen_host(), '192.0.2.10')
            run.assert_not_called()

    def test_invalid_bridge_bind_override_is_rejected(self):
        with mock.patch.dict(os.environ, {'MEKO_BRIDGE_BIND': 'not-an-ip'}):
            with self.assertRaisesRegex(RuntimeError, 'MEKO_BRIDGE_BIND'):
                host_bridge.listen_host()

    def test_linux_without_docker_falls_back_to_loopback(self):
        with mock.patch.dict(os.environ, {}, clear=False), \
                mock.patch.object(host_bridge, 'COMPOSE_MODE', False), \
                mock.patch.object(host_bridge.sys, 'platform', 'linux'), \
                mock.patch.object(host_bridge, 'run', side_effect=OSError('docker unavailable')):
            os.environ.pop('MEKO_BRIDGE_BIND', None)
            self.assertEqual(host_bridge.listen_host(), '127.0.0.1')

    def test_pool_paths_are_replaced_and_existing_known_hosts_are_retained(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            original = root / 'management-config'
            original.write_text('Host checker\n  IdentityFile "C:/Users/Lab User/.ssh/key"\n'
                                '  ProxyJump gateway\n  UserKnownHostsFile "C:/old/hosts"\n', encoding='utf-8')
            (root / 'known-hosts').write_bytes(b'fixture hosts')
            key = root / 'input-key'
            key.write_bytes(b'-----BEGIN FIXTURE-----\n')
            runtime = root / 'runtime'
            known_hosts = root / 'state' / 'known_hosts'

            rendered = bridge_ssh.prepare(original, key, runtime, known_hosts).read_text(encoding='utf-8')
            self.assertIn('ProxyJump gateway', rendered)
            self.assertNotIn('C:/', rendered)
            self.assertEqual((runtime / 'identity').read_bytes(), key.read_bytes())
            self.assertEqual(known_hosts.read_bytes(), b'fixture hosts')
            if os.name != 'nt':
                self.assertEqual((runtime / 'identity').stat().st_mode & 0o777, 0o600)
            known_hosts.write_bytes(b'updated hosts')
            bridge_ssh.prepare(original, key, runtime, known_hosts)
            self.assertEqual(known_hosts.read_bytes(), b'updated hosts')

    def test_missing_key_has_a_clear_error_and_writes_no_identity(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            key_source = root / 'placeholder'
            key_source.write_bytes(b'Set a key')
            with self.assertRaisesRegex(ValueError, 'MEKO_BRIDGE_SSH_KEY'):
                bridge_ssh.prepare(root / 'ssh-config', key_source, root / 'runtime')
            self.assertFalse((root / 'runtime' / 'identity').exists())

    def test_switching_pools_keeps_their_runtime_and_host_keys_separate(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            key = root / 'input-key'
            key.write_bytes(b'-----BEGIN FIXTURE-----\n')
            configs = []
            for pool in ['pool-a', 'pool-b']:
                directory = root / pool
                directory.mkdir()
                config = directory / 'management-config'
                config.write_text('Host checker\n  HostName 192.0.2.10\n  StrictHostKeyChecking accept-new\n', encoding='utf-8')
                (directory / 'known-hosts').write_text(pool, encoding='utf-8')
                configs.append(config)

            rendered = [bridge_ssh.prepare_pool(config, key, root / 'runtime', root / 'state') for config in configs]
            self.assertNotEqual(rendered[0], rendered[1])
            for config, pool in zip(rendered, ['pool-a', 'pool-b']):
                self.assertIn('stricthostkeychecking "yes"', config.read_text(encoding='utf-8'))
                self.assertNotIn('accept-new', config.read_text(encoding='utf-8'))
                known_hosts = root / 'state' / config.parent.name / 'known-hosts'
                self.assertEqual(known_hosts.read_text(encoding='utf-8'), pool)
            (configs[0].parent / 'known-hosts').write_text('updated keys', encoding='utf-8')
            bridge_ssh.prepare_pool(configs[0], key, root / 'runtime', root / 'state')
            self.assertEqual((root / 'state' / rendered[0].parent.name / 'known-hosts').read_text(), 'updated keys')
            self.assertEqual((root / 'state' / rendered[1].parent.name / 'known-hosts').read_text(), 'pool-b')

    def test_compose_flag_control_starts_collector_without_calling_docker(self):
        with mock.patch.multiple(host_bridge, COMPOSE_MODE=True, check_ssh=mock.Mock(return_value=True),
                                 start_collector=mock.Mock(return_value='started'), run=mock.Mock()):
            self.assertEqual(host_bridge.start_flag_system(), 'started')
            host_bridge.start_collector.assert_called_once_with()
            host_bridge.run.assert_not_called()

    def test_compose_flag_control_does_not_start_when_checker_is_unavailable(self):
        with mock.patch.multiple(host_bridge, COMPOSE_MODE=True, check_ssh=mock.Mock(return_value=False),
                                 start_collector=mock.Mock()):
            with self.assertRaises(RuntimeError):
                host_bridge.start_flag_system()
            host_bridge.start_collector.assert_not_called()

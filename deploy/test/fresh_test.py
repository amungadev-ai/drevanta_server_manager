import importlib.util
import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

BASE = pathlib.Path(__file__).parents[1]
sys.path.insert(0, str(BASE))
spec = importlib.util.spec_from_file_location('fresh', BASE / 'fresh.py')
fresh = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fresh)
sys.path.pop(0)


class FreshSetupContract(unittest.TestCase):
    def setUp(self):
        pathlib.Path('var/tests').mkdir(parents=True, exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir='var/tests')
        self.root = pathlib.Path(self.tmp.name).resolve()
        self.old = self.file('/opt/drevanta/releases/0.4.0-linux-x64/VERSION', '0.4.0\n').parent
        self.p('/opt/drevanta/current').symlink_to(self.old)
        self.file('/etc/drevanta/install.json', json.dumps({'format': 1, 'phase': 'installed', 'serverIP': '95.211.164.33'}))
        self.file('/etc/drevanta/server.env', 'DREVANTA_DATA="/var/lib/drevanta/control-plane"\n')
        self.file('/etc/drevanta/agent.json', json.dumps({'consoleCertificates': ['drevanta-console-ip-95-211-164-33', 'drevanta-console-domain-panel'], 'reservedHostnames': ['panel.example.com']}))
        self.file('/var/lib/drevanta/control-plane/master.key', 'original-private-key')
        self.file('/var/lib/drevanta/control-plane/control.sqlite', 'owner-and-mfa')
        self.file('/var/lib/drevanta-agent/routes/application_123.json', 'old-route-metadata')
        self.file('/etc/nginx/conf.d/drevanta-application_123.conf', '# Drevanta managed application application_123\nserver {}')
        self.file('/etc/nginx/conf.d/drevanta-console-domain.conf', '# Drevanta managed console route.\nserver {}')
        self.file('/etc/nginx/conf.d/drevanta-console-ip.conf', '# Drevanta managed console route.\nIP certificate retained')
        self.file('/etc/nginx/conf.d/customer.conf', 'unmanaged customer site')
        self.file('/root/.ssh/authorized_keys', 'original-root-access')
        self.file('/var/lib/drevanta-certificates/ip/fullchain.pem', 'retained certificate')
        self.file('/usr/local/libexec/drevanta/management.py', 'old-helper')
        self.calls, self.containers, self.fail_install, self.install_count = [], [], False, 0
        for index, (name, labels) in enumerate([('school-api', {'drevanta.managed': 'true'}), ('drevanta-mysql', {'drevanta.database': 'mysql'}), ('other-app', {})]):
            self.containers.append({'Id': str(index + 1) * 64, 'Name': '/' + name, 'Config': {'Labels': labels}, 'State': {'Running': True}, 'HostConfig': {'RestartPolicy': {'Name': 'unless-stopped'}}, 'Mounts': [{'Type': 'volume', 'Name': 'existing-database-volume'}]})

    def p(self, name):
        return self.root / name.lstrip('/')

    def file(self, name, content):
        path = self.p(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return path

    def command(self, argv):
        self.calls.append(argv)
        if argv[:3] == ['docker', 'ps', '-aq']:
            return ' '.join(item['Id'] for item in self.containers)
        if argv[:2] == ['docker', 'inspect']:
            return json.dumps(self.containers)
        if argv[:2] == ['systemctl', 'is-active']:
            return 'active' if argv[2] != 'drevanta-renew.service' else 'inactive'
        return ''

    def install(self):
        self.install_count += 1
        self.assertFalse(self.p('/var/lib/drevanta/control-plane/control.sqlite').exists())
        self.assertNotIn('panel.example.com', self.p('/etc/drevanta/agent.json').read_text())
        self.file('/var/lib/drevanta/control-plane/master.key', 'new-private-key')
        self.file('/usr/local/libexec/drevanta/management.py', 'new-helper')
        if self.fail_install:
            raise RuntimeError('simulated HTTPS failure')

    def setup(self):
        return fresh.FreshSetup(self.root / 'package', 'a' * 64, root=self.root, command=self.command, install=self.install)

    def archive(self):
        return next(self.p('/var/lib/drevanta-fresh').iterdir())

    def tearDown(self):
        self.tmp.cleanup()

    def test_reset_archives_owner_key_routes_and_config_without_touching_os_or_unmanaged_data(self):
        with patch('builtins.print'):
            self.setup().run()
        archive = self.archive()
        self.assertEqual((archive / 'saved/var/lib/drevanta/control-plane/master.key').read_text(), 'original-private-key')
        self.assertEqual((archive / 'saved/var/lib/drevanta/control-plane/control.sqlite').read_text(), 'owner-and-mfa')
        self.assertEqual(archive.stat().st_mode & 0o777, 0o700)
        self.assertEqual((archive / 'manifest.json').stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads((archive / 'manifest.json').read_text())['phase'], 'complete')
        self.assertEqual(self.p('/root/.ssh/authorized_keys').read_text(), 'original-root-access')
        self.assertEqual(self.p('/etc/nginx/conf.d/customer.conf').read_text(), 'unmanaged customer site')
        self.assertEqual(self.p('/var/lib/drevanta-certificates/ip/fullchain.pem').read_text(), 'retained certificate')
        self.assertTrue(self.p('/etc/nginx/conf.d/drevanta-console-ip.conf').is_file())
        self.assertFalse(self.p('/etc/nginx/conf.d/drevanta-console-domain.conf').exists())
        self.assertRegex(self.p('/etc/drevanta/server.env').read_text(), 'DREVANTA_VOLUME_NAMESPACE="[a-f0-9]{16}"')
        self.assertEqual([call[-1] for call in self.calls if call[:2] == ['docker', 'stop']], ['1' * 64, '2' * 64])
        self.assertTrue(any(call[:3] == ['docker', 'update', '--restart=no'] for call in self.calls))
        self.assertEqual(len([call for call in self.calls if call[:2] == ['docker', 'rename']]), 1)
        allowed_rm = {item['Id'] for item in self.containers if item['Config']['Labels'].get('drevanta.managed') and not item['Config']['Labels'].get('drevanta.database')}
        destructive = [call for call in self.calls if any(word in call for word in ['prune', 'remove', 'apt-get']) or ('rm' in call and (call[:2] != ['docker', 'rm'] or call[2] not in allowed_rm))]
        self.assertFalse(destructive, 'only retired application containers may be removed: ' + str(destructive))

    def test_failed_install_restores_old_data_helpers_and_services_and_keeps_failed_data(self):
        self.fail_install = True
        with self.assertRaisesRegex(RuntimeError, 'previous installation was restored'), patch('builtins.print'):
            self.setup().run()
        self.assertEqual(self.p('/var/lib/drevanta/control-plane/master.key').read_text(), 'original-private-key')
        self.assertEqual(self.p('/var/lib/drevanta/control-plane/control.sqlite').read_text(), 'owner-and-mfa')
        self.assertEqual(self.p('/usr/local/libexec/drevanta/management.py').read_text(), 'old-helper')
        self.assertTrue(self.p('/etc/nginx/conf.d/drevanta-application_123.conf').exists())
        self.assertEqual(self.p('/opt/drevanta/current').resolve(), self.old)
        self.assertEqual((self.archive() / 'failed-attempt/var/lib/drevanta/control-plane/master.key').read_text(), 'new-private-key')
        self.assertEqual(json.loads((self.archive() / 'manifest.json').read_text())['phase'], 'rolled-back')
        self.assertIn(['docker', 'rename', '2' * 64, 'drevanta-mysql'], self.calls)
        self.assertNotIn(['docker', 'start', '3' * 64], self.calls)

    def test_unmanaged_config_and_symlinks_fail_before_stopping_any_services(self):
        self.p('/etc/nginx/conf.d/drevanta-application_123.conf').write_text('customer configuration')
        with self.assertRaisesRegex(RuntimeError, 'unmanaged'):
            self.setup().run()
        self.assertEqual(self.calls, [])
        self.p('/etc/nginx/conf.d/drevanta-application_123.conf').unlink()
        self.p('/var/lib/drevanta/control-plane').rename(self.p('/var/lib/drevanta/real-data'))
        self.p('/var/lib/drevanta/control-plane').symlink_to(self.p('/var/lib/drevanta/real-data'))
        with self.assertRaisesRegex(RuntimeError, 'symbolic link'):
            self.setup().run()
        self.assertEqual(self.calls, [])

    def test_interrupted_archive_move_leaves_unmoved_originals_in_place(self):
        rename = os.rename
        failed = False
        def interrupt(source, destination):
            nonlocal failed
            if not failed and str(source).endswith('/drevanta-agent/routes'):
                failed = True
                raise OSError('simulated archive interruption')
            return rename(source, destination)
        with patch.object(fresh.os, 'rename', side_effect=interrupt), patch('builtins.print'):
            with self.assertRaisesRegex(RuntimeError, 'previous installation was restored'):
                self.setup().run()
        self.assertEqual(self.p('/var/lib/drevanta/control-plane/control.sqlite').read_text(), 'owner-and-mfa')
        self.assertEqual(self.p('/var/lib/drevanta-agent/routes/application_123.json').read_text(), 'old-route-metadata')
        self.assertTrue(self.p('/etc/nginx/conf.d/drevanta-application_123.conf').exists())
        self.assertEqual(self.install_count, 0)

    def test_unmanaged_database_name_and_custom_ssh_setup_are_preserved(self):
        self.containers[1]['Config']['Labels'] = {}
        with self.assertRaisesRegex(RuntimeError, 'unmanaged container'):
            self.setup().run()
        self.assertFalse(any(call[0] == 'systemctl' for call in self.calls))
        self.calls.clear()
        self.p('/etc/drevanta/server.env').write_text('DREVANTA_SSH_HOME="/root"\n')
        with self.assertRaisesRegex(RuntimeError, 'managed SSH keys'):
            self.setup().run()
        self.assertEqual(self.calls, [])

    def test_first_install_uses_normal_installer_and_incomplete_onboarding_can_be_archived(self):
        self.p('/etc/drevanta/install.json').unlink()
        installed = []
        value = self.setup()
        value.external_install = lambda: installed.append(True)
        value.run()
        self.assertEqual(installed, [True])
        self.assertEqual(self.calls, [])


if __name__ == '__main__':
    unittest.main()

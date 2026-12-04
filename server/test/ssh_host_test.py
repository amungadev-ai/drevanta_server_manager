import base64
import importlib.util
import json
import os
import pathlib
import struct
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('ssh_host', pathlib.Path(__file__).parents[1] / 'ssh_host.py')
ssh = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ssh)


class SSHHostContract(unittest.TestCase):
    def setUp(self):
        pathlib.Path('var/tests').mkdir(parents=True, exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir='var/tests')
        self.root = pathlib.Path(self.tmp.name)
        self.config = {'sshManagedUID': 1001}
        self.account = SimpleNamespace(pw_uid=1001, pw_gid=1001, pw_dir=ssh.HOME, pw_shell='/bin/bash')
        self.calls = []
        self.file('etc/ssh/sshd_config', 'Include /etc/ssh/sshd_config.d/*.conf\nPermitRootLogin prohibit-password\n')
        self.file('etc/drevanta/agent.json', json.dumps(self.config))
        self.file('root/.ssh/authorized_keys', 'existing-root-key')
        algorithm = b'ssh-ed25519'
        self.key = 'ssh-ed25519 ' + base64.b64encode(struct.pack('>I', len(algorithm)) + algorithm + struct.pack('>I', 32) + b'x' * 32).decode()

    def file(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return path

    def command(self, args):
        self.calls.append(args)
        return 'port 2222' if '-T' in args else ''

    def reconcile(self, keys, command=None):
        with patch.object(ssh.os, 'chown'):
            return ssh.reconcile({'action': 'ssh.reconcile', 'keys': keys}, self.config, root=self.root, command=command or self.command, account_lookup=lambda _: self.account)

    def tearDown(self):
        self.tmp.cleanup()

    def test_public_keys_apply_to_only_the_unprivileged_account_and_revoke_preserves_unmanaged_keys(self):
        target = self.file('var/lib/drevanta-shell/.ssh/authorized_keys', 'unmanaged-key\n')
        result = self.reconcile([self.key])
        self.assertEqual(result['account'], 'drevanta-ssh')
        self.assertEqual(result['port'], 2222)
        self.assertIn(self.key, target.read_text())
        self.reconcile([])
        self.assertNotIn(self.key, target.read_text())
        self.assertIn('unmanaged-key', target.read_text())
        self.assertEqual((self.root / 'root/.ssh/authorized_keys').read_text(), 'existing-root-key')
        settings = (self.root / 'etc/ssh/sshd_config.d/drevanta.conf').read_text()
        self.assertIn('Match User drevanta-ssh', settings)
        self.assertIn('PasswordAuthentication no', settings)
        self.assertIn('AllowTcpForwarding local', settings)
        self.assertNotIn('Match User root', settings)
        self.assertIn(['/usr/sbin/sshd', '-t'], self.calls)

    def test_bad_private_keys_command_options_and_root_accounts_are_rejected(self):
        for value in ['-----BEGIN PRIVATE KEY-----', 'command="id" ' + self.key, self.key + '\nsecond-line']:
            with self.assertRaises(ValueError):
                self.reconcile([value])
        self.account.pw_uid = 0
        self.config['sshManagedUID'] = 0
        with self.assertRaisesRegex(ValueError, 'unprivileged'):
            self.reconcile([self.key])

    def test_unmanaged_account_and_symlinked_authorized_keys_are_preserved(self):
        self.config.clear()
        with self.assertRaisesRegex(ValueError, 'outside'):
            self.reconcile([self.key])
        self.config['sshManagedUID'] = 1001
        target = self.file('var/lib/drevanta-shell/.ssh/authorized_keys', 'unchanged')
        target.unlink()
        target.symlink_to(self.root / 'root/.ssh/authorized_keys')
        with self.assertRaisesRegex(ValueError, 'symbolic link'):
            self.reconcile([self.key])
        self.assertEqual((self.root / 'root/.ssh/authorized_keys').read_text(), 'existing-root-key')

    def test_drop_in_include_inside_a_match_block_is_refused_before_mutation(self):
        self.file('etc/ssh/sshd_config', 'Match User root\n    Include /etc/ssh/sshd_config.d/*.conf\n')
        with self.assertRaisesRegex(ValueError, 'global scope'):
            self.reconcile([self.key])
        self.assertEqual(self.calls, [])

    def test_failed_sshd_validation_rolls_back_the_key_file_and_match_configuration(self):
        target = self.file('var/lib/drevanta-shell/.ssh/authorized_keys', 'unmanaged-key\n')
        def fail(args):
            if '-t' in args:
                raise RuntimeError('invalid SSH configuration')
            return ''
        with self.assertRaisesRegex(RuntimeError, 'invalid SSH'):
            self.reconcile([self.key], fail)
        self.assertEqual(target.read_text(), 'unmanaged-key\n')
        self.assertFalse((self.root / 'etc/ssh/sshd_config.d/drevanta.conf').exists())


if __name__ == '__main__':
    unittest.main()

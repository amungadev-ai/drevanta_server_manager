import importlib.util
import io
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import console_tls as tls
import mail_tls


class MailTLS(unittest.TestCase):
    def setUp(self):
        pathlib.Path('var/tests').mkdir(parents=True, exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir='var/tests'); self.root = pathlib.Path(self.tmp.name)
        self.metadata = self.root / 'metadata'; self.nginx = self.root / 'nginx'; self.nginx.mkdir()
        self.config = self.root / 'agent.json'; self.certificates = self.root / 'certificates'; self.config.write_text('{}')
        self.paths = patch.multiple(tls, ROOT=self.metadata, ACME=self.metadata / 'acme', NGINX=self.nginx, CONFIG=self.config, CERTIFICATES=self.certificates); self.paths.start()
    def tearDown(self):
        self.paths.stop(); self.tmp.cleanup()
    def certificate(self, args):
        name = args[args.index('--cert-name') + 1]; directory = self.certificates / name; directory.mkdir(parents=True, exist_ok=True); (directory / 'fullchain.pem').write_text('public-fixture')
    def command(self, args, timeout=240):
        return 'notAfter=Dec 31 00:00:00 2027 GMT' if '-enddate' in args else ''
    def response(self):
        response = io.BytesIO(b'healthy'); response.status = 200; response.headers = {'X-Drevanta-Mail': 'mail.school.test'}; return response
    def test_mail_certificate_is_owned_reserved_and_reusable(self):
        config = {'reservedHostnames': ['panel.school.test']}
        with patch.object(tls, 'run', side_effect=self.command), patch.object(tls, 'reload_nginx'), patch.object(tls, 'certbot', side_effect=self.certificate), patch.object(tls.urllib.request, 'urlopen', side_effect=lambda *args, **kwargs: self.response()):
            result = mail_tls.configure({'action': 'mail.certificate', 'hostname': 'mail.school.test'}, config)
            self.assertTrue(result['tls']); self.assertIn('mail.school.test', config['reservedHostnames']); self.assertEqual(config['mailHostname'], 'mail.school.test')
            self.assertTrue(mail_tls.configure({'action': 'mail.certificate', 'hostname': 'mail.school.test'}, config)['tls'])
        text = next(self.nginx.glob('drevanta-mail-*.conf')).read_text(); self.assertIn('ssl_protocols TLSv1.2 TLSv1.3', text); self.assertIn('location = /mail-healthz', text); self.assertNotIn('proxy_pass', text)
    def test_validation_preserves_console_and_rejects_arbitrary_paths(self):
        for data in [{'action': 'mail.certificate', 'hostname': 'panel.school.test'}, {'action': 'mail.certificate', 'hostname': 'mail.school.test', 'certificatePath': '/etc/shadow'}, {'action': 'mail.certificate', 'hostname': 'bad;command.school.test'}]:
            with self.assertRaises(ValueError): mail_tls.configure(data, {'reservedHostnames': ['panel.school.test']})
        self.assertEqual(list(self.nginx.iterdir()), [])
    def test_failed_public_verification_removes_only_its_own_new_route(self):
        customer = self.nginx / 'customer.conf'; customer.write_text('untouched')
        with patch.object(tls, 'run', side_effect=self.command), patch.object(tls, 'reload_nginx'), patch.object(tls, 'certbot', side_effect=self.certificate), patch.object(tls.urllib.request, 'urlopen', side_effect=RuntimeError('public DNS unavailable')):
            with self.assertRaisesRegex(RuntimeError, 'public DNS'): mail_tls.configure({'action': 'mail.certificate', 'hostname': 'mail.school.test'}, {})
        self.assertEqual(customer.read_text(), 'untouched'); self.assertEqual(list(self.nginx.glob('drevanta-mail-*.conf')), [])
    def test_mail_renewal_restarts_only_a_running_owned_container_on_certificate_change(self):
        self.metadata.mkdir(); (self.metadata / 'mail.json').write_text(json.dumps({'hostname': 'mail.school.test', 'certificateName': 'drevanta-mail-mail.school.test'})); self.certificate(['renew', '--cert-name', 'drevanta-mail-mail.school.test']); calls = []
        certificate = self.certificates / 'drevanta-mail-mail.school.test/fullchain.pem'
        def command(args, timeout=240):
            calls.append(args)
            return json.dumps([{'Config': {'Labels': {'drevanta.managed': 'true', 'drevanta.mail': 'true'}}, 'State': {'Running': True}}]) if 'inspect' in args else ''
        with patch.object(tls, 'certbot', side_effect=lambda args: certificate.write_text('renewed')), patch.object(tls, 'reload_nginx'), patch.object(tls, 'run', side_effect=command): tls.renew()
        self.assertIn(['/usr/bin/docker', 'restart', 'drevanta-mail'], calls)
        calls.clear()
        with patch.object(tls, 'certbot'), patch.object(tls, 'reload_nginx'), patch.object(tls, 'run', side_effect=command): tls.renew()
        self.assertEqual(calls, [])

if __name__ == '__main__': unittest.main()

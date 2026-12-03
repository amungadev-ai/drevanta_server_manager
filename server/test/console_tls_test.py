import importlib.util
import io
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('tls',pathlib.Path(__file__).parents[1]/'console_tls.py');tls=importlib.util.module_from_spec(spec);spec.loader.exec_module(tls)
class ConsoleTLS(unittest.TestCase):
    def setUp(self):
        pathlib.Path('var/tests').mkdir(parents=True,exist_ok=True);self.tmp=tempfile.TemporaryDirectory(dir='var/tests');self.root=pathlib.Path(self.tmp.name);self.config=self.root/'agent.json';self.config.write_text(json.dumps({'serverIP':'95.211.164.33'}));self.nginx=self.root/'nginx';self.nginx.mkdir();self.certificates=self.root/'certificates';self.args=[]
        self.paths=patch.multiple(tls,ROOT=self.root/'metadata',ACME=self.root/'metadata/acme',CONFIG=self.config,NGINX=self.nginx,CERTIFICATES=self.certificates);self.paths.start()
    def tearDown(self):self.paths.stop();self.tmp.cleanup()
    def certbot(self,args):
        self.args.append(args);name=args[args.index('--cert-name')+1];path=self.certificates/name/'fullchain.pem';path.parent.mkdir(parents=True,exist_ok=True);path.write_text('fixture')
    def response(self):
        value=io.BytesIO(json.dumps({'service':'drevanta-control-plane'}).encode());value.status=200;value.headers={'X-Drevanta-Console':'1'};return value
    def test_ip_certificate_uses_shortlived_profile_then_verifies_public_serving_path(self):
        with patch.object(tls,'run',return_value=''),patch.object(tls,'reload_nginx'),patch.object(tls,'certbot',side_effect=self.certbot),patch.object(tls.urllib.request,'urlopen',return_value=self.response()):result=tls.configure('95.211.164.33',True)
        self.assertTrue(result['tls']);self.assertIn('--ip-address',self.args[0]);self.assertIn('--required-profile',self.args[0]);self.assertIn('shortlived',self.args[0]);self.assertIn('listen 443 ssl default_server',(self.nginx/'drevanta-console-ip.conf').read_text());self.assertEqual((self.root/'metadata/acme').stat().st_mode&0o777,0o755)
    def test_health_failure_restores_the_previous_owned_route(self):
        path=self.nginx/'drevanta-console-domain.conf';previous=tls.HEADER+'\nold route';path.write_text(previous)
        with patch.object(tls,'run',return_value=''),patch.object(tls,'reload_nginx'),patch.object(tls,'certbot',side_effect=self.certbot),patch.object(tls.urllib.request,'urlopen',side_effect=RuntimeError('health failed')):
            with self.assertRaisesRegex(RuntimeError,'health failed'):tls.configure('panel.example.com')
        self.assertEqual(path.read_text(),previous)
    def test_resume_renews_an_expired_certificate_before_printing_readiness(self):
        certificate=self.certificates/tls.certificate_name('95.211.164.33',True)/'fullchain.pem';certificate.parent.mkdir(parents=True);certificate.write_text('expired');checks=[]
        def run(arguments,timeout=240):
            if '-checkend'in arguments:
                checks.append(arguments)
                if len(checks)==1:raise RuntimeError('certificate expired')
            return ''
        with patch.object(tls,'run',side_effect=run),patch.object(tls,'reload_nginx'),patch.object(tls,'certbot',side_effect=self.certbot),patch.object(tls.urllib.request,'urlopen',return_value=self.response()):result=tls.configure('95.211.164.33',True)
        self.assertTrue(result['tls']);self.assertEqual(self.args[0][0],'renew');self.assertEqual(len(checks),2)
    def test_invalid_identifiers_and_unmanaged_routes_are_preserved(self):
        for name in ['127.0.0.1','10.0.0.1','203.0.113.1']:
            with self.assertRaises(ValueError):tls.validate(name,True)
        with self.assertRaises(ValueError):tls.validate('name;command.example.com')
        path=self.nginx/'drevanta-console-ip.conf';path.write_text('unmanaged')
        with self.assertRaisesRegex(ValueError,'preserved'):tls.configure('95.211.164.33',True)
        self.assertEqual(path.read_text(),'unmanaged')
    def test_commented_distribution_examples_do_not_reserve_https(self):
        inventory='''# configuration file /etc/nginx/sites-enabled/default:
server {
 listen 80 default_server; # listen 443 ssl default_server;
 # SSL configuration
 # listen 443 ssl default_server;
 # listen [::]:443 ssl default_server;
 # server_name 95.211.164.33;
 server_name _;
 return 200 "example: listen 443 ssl default_server; # documentation";
}
'''
        with patch.object(tls,'run',return_value=inventory):tls.assert_available('95.211.164.33',self.nginx/'drevanta-console-ip.conf',True)
    def test_active_default_listeners_still_block_without_changing_their_configuration(self):
        for directive in ['listen 443 ssl default_server;', 'listen [::]:443 ssl default_server;', 'listen 95.211.164.33:443 ssl default_server;', 'listen "443"\n ssl\n default_server;']:
            with self.subTest(directive=directive),patch.object(tls,'run',return_value='# configuration file /etc/nginx/conf.d/customer.conf:\nserver { '+directive+' }'),patch.object(tls,'certbot')as request:
                with self.assertRaisesRegex(ValueError,'default HTTPS listener.*customer.conf'):tls.configure('95.211.164.33',True)
                request.assert_not_called();self.assertFalse((self.nginx/'drevanta-console-ip.conf').exists())
    def test_only_the_owned_file_is_exempt_and_active_server_names_remain_protected(self):
        owned=self.nginx/'drevanta-console-ip.conf';inventory=f'# configuration file {owned}:\nserver {{ listen 443 ssl default_server; server_name 95.211.164.33; }}\n'
        with patch.object(tls,'run',return_value=inventory):tls.assert_available('95.211.164.33',owned,True)
        inventory+='# configuration file /etc/nginx/conf.d/customer.conf:\nserver { server_name\n 95.211.164.33; }\n'
        with patch.object(tls,'run',return_value=inventory):
            with self.assertRaisesRegex(ValueError,'another Nginx site.*customer.conf'):tls.assert_available('95.211.164.33',owned,True)
    def test_renewal_selects_only_managed_certificates_and_continues_after_one_failure(self):
        self.config.write_text(json.dumps({'consoleCertificates':['drevanta-console-ip-95.211.164.33']}));routes=self.root/'metadata/routes';routes.mkdir(parents=True);(routes/'application_fixture.json').write_text(json.dumps({'hostname':'app.example.com'}));calls=[]
        def renew(args):
            calls.append(args)
            if 'app.example.com'in args:raise RuntimeError('temporary renewal failure')
        with patch.object(tls,'certbot',side_effect=renew),patch.object(tls,'reload_nginx'):
            with self.assertRaisesRegex(RuntimeError,'renewal'):tls.renew()
        self.assertEqual(len(calls),2);self.assertTrue(all('--no-directory-hooks'in args for args in calls))
if __name__=='__main__':unittest.main()

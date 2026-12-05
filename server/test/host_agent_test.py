import importlib.util
import pathlib
import unittest
import tempfile
import os
import json
import hashlib
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('agent', pathlib.Path(__file__).parents[1] / 'host-agent.py')
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)

class HostAgentContract(unittest.TestCase):
    def valid(self):
        return {'action':'proxy.publish','applicationId':'application_00000000-0000-0000-0000-000000000000','hostname':'school.example.com','port':32100,'healthPath':'/health'}
    def test_scope_is_a_single_typed_proxy_operation(self):
        self.assertEqual(agent.validate_request(self.valid(), {}), self.valid())
        for change in [{'action':'shell'},{'hostname':'panel.example.com'},{'hostname':'school.example.com; rm -rf /'},{'port':22},{'healthPath':'//169.254.169.254/'},{'applicationId':'../../nginx.conf'}]:
            with self.assertRaises(ValueError):
                agent.validate_request({**self.valid(),**change}, {'reservedHostnames':['panel.example.com']})
    def test_tls_configuration_routes_only_to_loopback_and_contains_an_application_proof_header(self):
        config=agent.configuration(self.valid(),True)
        self.assertIn('proxy_pass http://127.0.0.1:32100',config)
        self.assertIn('X-Drevanta-Application application_',config)
        self.assertIn('ssl_protocols TLSv1.2 TLSv1.3',config)
        self.assertNotIn('0.0.0.0:32100',config)
    def test_acme_configuration_does_not_publish_an_unverified_candidate(self):
        config=agent.configuration(self.valid())
        self.assertIn('return 503',config)
        self.assertNotIn('proxy_pass',config)
    def test_public_health_failure_restores_the_previous_owned_route(self):
        pathlib.Path('var/tests').mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir='var/tests') as directory:
            root=pathlib.Path(directory); nginx=root/'nginx';nginx.mkdir();certificates=root/'certificates';cert=(certificates/'school.example.com');cert.mkdir(parents=True);(cert/'fullchain.pem').write_text('fixture')
            path=nginx/('drevanta-'+self.valid()['applicationId']+'.conf');previous='# Drevanta managed application fixture\nold route\n';path.write_text(previous)
            with patch.multiple(agent,ROOT=root/'metadata',NGINX=nginx,ACME=root/'acme',CERTIFICATES=certificates),patch.object(agent,'run',return_value=''),patch.object(agent,'reload_nginx') as reload,patch.object(agent.urllib.request,'build_opener') as opener:
                opener.return_value.open.side_effect=RuntimeError('public health failed')
                with self.assertRaisesRegex(RuntimeError,'public health failed'): agent.publish(self.valid(),{})
                self.assertEqual(path.read_text(),previous);self.assertEqual(reload.call_count,2)
    def test_failed_proxy_recovery_is_reported_as_uncertain(self):
        pathlib.Path('var/tests').mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir='var/tests') as directory:
            root=pathlib.Path(directory);nginx=root/'nginx';nginx.mkdir();certificates=root/'certificates';cert=(certificates/'school.example.com');cert.mkdir(parents=True);(cert/'fullchain.pem').write_text('fixture')
            with patch.multiple(agent,ROOT=root/'metadata',NGINX=nginx,ACME=root/'acme',CERTIFICATES=certificates),patch.object(agent,'run',return_value=''),patch.object(agent,'reload_nginx',side_effect=RuntimeError('reload failed')):
                with self.assertRaises(agent.RecoveryRequired): agent.publish(self.valid(),{})
    def test_socket_parent_remains_traversable_for_the_service_group_under_private_umask(self):
        pathlib.Path('var/tests').mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir='var/tests') as directory:
            target=pathlib.Path(directory)/'agent'/'control.sock'
            previous=os.umask(0o077)
            try:
                with patch.object(agent,'SOCKET',target),patch.object(agent.os,'chown') as chown:
                    agent.prepare_socket_directory(SimpleNamespace(pw_gid=1234))
                    chown.assert_called_once_with(target.parent,0,1234)
                    self.assertEqual(target.parent.stat().st_mode&0o777,0o750)
            finally:os.umask(previous)

    def test_alias_publication_and_removal_preserve_the_primary_route(self):
        pathlib.Path('var/tests').mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir='var/tests') as directory:
            root=pathlib.Path(directory);nginx=root/'nginx';nginx.mkdir();certificates=root/'certificates';hostname='admin.school.example.com';cert=certificates/hostname;cert.mkdir(parents=True);(cert/'fullchain.pem').write_text('fixture')
            app=self.valid()['applicationId'];primary=nginx/('drevanta-'+app+'.conf');content='# Drevanta managed application '+app+'\nserver { server_name school.example.com; }\n';primary.write_text(content)
            class Response:
                status=200
                headers={'X-Drevanta-Application':app}
                def __enter__(self):return self
                def __exit__(self,*args):pass
            with patch.multiple(agent,ROOT=root/'metadata',NGINX=nginx,ACME=root/'acme',CERTIFICATES=certificates),patch.object(agent,'run',return_value=''),patch.object(agent,'reload_nginx'),patch.object(agent.urllib.request,'build_opener')as opener:
                opener.return_value.open.return_value=Response();result=agent.publish({**self.valid(),'hostname':hostname},{})
                self.assertTrue(result['tls']);self.assertEqual(primary.read_text(),content)
                alias=nginx/('drevanta-'+app+'-'+hashlib.sha256(hostname.encode()).hexdigest()[:16]+'.conf');self.assertTrue(alias.exists())
                agent.remove_route({'action':'proxy.remove','applicationId':app,'hostname':hostname},{})
                self.assertFalse(alias.exists());self.assertEqual(primary.read_text(),content)

    def test_redirect_configuration_rejects_nginx_injection_and_does_not_expose_a_backend(self):
        valid={**self.valid(),'redirect':{'url':'https://elsewhere.example.com/path','status':302}}
        agent.validate_request(valid,{})
        content=agent.configuration(valid,True);self.assertIn('return 302 "https://elsewhere.example.com/path";',content);self.assertNotIn('proxy_pass',content)
        for url in ['https://elsewhere.example.com/$host','https://elsewhere.example.com/;include','javascript:alert(1)','https://school.example.com/']:
            with self.assertRaises(ValueError):agent.validate_request({**valid,'redirect':{'url':url,'status':302}},{})

    def test_failed_reassignment_restores_previous_owned_route_and_metadata(self):
        pathlib.Path('var/tests').mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir='var/tests')as directory:
            root=pathlib.Path(directory);nginx=root/'nginx';nginx.mkdir();metadata=root/'metadata/routes';metadata.mkdir(parents=True)
            app=self.valid()['applicationId'];path=nginx/('drevanta-'+app+'.conf');previous='# Drevanta managed application '+app+'\nserver { server_name school.example.com; }\n';path.write_text(previous);record=metadata/(app+'.json');record.write_text(json.dumps(self.valid()))
            with patch.multiple(agent,ROOT=root/'metadata',NGINX=nginx),patch.object(agent,'reload_nginx'),patch.object(agent,'publish',side_effect=RuntimeError('candidate HTTPS failed')):
                with self.assertRaisesRegex(RuntimeError,'candidate HTTPS failed'):agent.reassign_route({**self.valid(),'action':'proxy.reassign','previousApplicationId':app,'applicationId':'application_11111111-1111-1111-1111-111111111111'},{})
                self.assertEqual(path.read_text(),previous);self.assertTrue(record.exists())

if __name__=='__main__':
    unittest.main()

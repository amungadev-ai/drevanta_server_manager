import contextlib
import hashlib
import importlib.util
import io
import json
import os
import pathlib
import tarfile
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch
BASE=pathlib.Path(__file__).parents[1]
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path);value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
payload=module('payload',BASE/'release_payload.py');installer=module('install',BASE/'install.py')
class ReleaseSafety(unittest.TestCase):
    def setUp(self):pathlib.Path('var/tests').mkdir(parents=True,exist_ok=True);self.tmp=tempfile.TemporaryDirectory(dir='var/tests');self.root=pathlib.Path(self.tmp.name)
    def tearDown(self):self.tmp.cleanup()
    def archive(self,name,content,link=False):
        path=self.root/'package.tar.gz'
        with tarfile.open(path,'w:gz')as output:
            item=tarfile.TarInfo(name)
            if link:item.type=tarfile.SYMTYPE;item.linkname=content;output.addfile(item)
            else:data=content.encode();item.size=len(data);output.addfile(item,io.BytesIO(data))
        return path
    def test_paths_and_links_are_rejected_before_extraction(self):
        for name,content,link in [('../escape','bad',False),('/etc/escape','bad',False),('server','/etc',True)]:
            with self.assertRaises(ValueError):payload.safe_extract(self.archive(name,content,link),self.root/'out')
            self.assertFalse((self.root/'escape').exists())
    def test_corrupt_download_is_rejected(self):
        asset={'digest':'sha256:'+hashlib.sha256(b'expected').hexdigest(),'size':8,'browser_download_url':'https://github.com/'+payload.REPOSITORY+'/releases/download/v0.3.0/package.tar.gz'}
        with patch.object(payload,'open_https',return_value=io.BytesIO(b'modified')):
            with self.assertRaisesRegex(ValueError,'integrity'):payload.download_asset(asset,self.root/'download')
    def test_missing_digest_and_wrong_source_are_rejected(self):
        for asset in [{'digest':'','size':10},{'digest':'sha256:'+'a'*64,'size':10,'browser_download_url':'https://other.example.com/package'}]:
            with self.assertRaises(ValueError):payload.download_asset(asset,self.root/'download')
class InstallationContract(unittest.TestCase):
    def setUp(self):
        pathlib.Path('var/tests').mkdir(parents=True,exist_ok=True);self.tmp=tempfile.TemporaryDirectory(dir='var/tests');self.root=pathlib.Path(self.tmp.name);self.package=self.root/'release';self.package.mkdir()
        for name in ['runtime/bin/node','server/host-agent.py','server/console_tls.py','server/ssh_host.py','server/mail_tls.py','deploy/management.py','deploy/control_backup.py','server/setup-cli.mjs','server/main.mjs']:
            path=self.package/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_text('fixture')
        (self.package/'release.json').write_text(json.dumps({'version':'0.3.0','sourceCommit':'a'*40}));self.target=self.root/'host';self.target.mkdir();self.calls=[];self.failed_tls=False;self.owner=False
    def tearDown(self):self.tmp.cleanup()
    def command(self,argv,sensitive=False):
        self.calls.append((argv,sensitive))
        if 'configure-ip'in argv and self.failed_tls:raise RuntimeError('HTTP validation unreachable')
        if 'claim'in argv:return 'https://95.211.164.33/#claim=dv_claim_'+'x'*43
        return ''
    def probe(self,path):
        if path=='/healthz':return {'service':'drevanta-control-plane'}
        return {'initialized':True}if self.owner else None
    def install(self):
        account=SimpleNamespace(pw_dir='/var/lib/drevanta',pw_uid=os.getuid(),pw_gid=os.getgid());value=installer.Installer(self.package,'b'*64,address='95.211.164.33',root=self.target,command=self.command,probe=self.probe)
        with patch.object(installer.pwd,'getpwnam',return_value=account),patch.object(value,'own'),contextlib.redirect_stdout(io.StringIO())as output:value.install();return output.getvalue()
    def test_bundled_runtime_is_used_without_npm_or_terminal_account_creation(self):
        output=self.install();self.assertIn('https://95.211.164.33/#claim=',output);commands=[' '.join(argv)for argv,_ in self.calls];self.assertFalse(any('npm 'in command or'git clone'in command for command in commands));apt=next(argv for argv,_ in self.calls if argv[:2]==['apt-get','install']);self.assertIn('--no-install-recommends',apt);self.assertNotIn('nodejs',apt);self.assertNotIn('npm',apt);self.assertEqual((self.target/'opt/drevanta').stat().st_mode&0o777,0o755);self.assertTrue((self.target/'opt/drevanta/current/runtime/bin/node').is_file());self.assertTrue(next(sensitive for argv,sensitive in self.calls if'claim'in argv));self.assertNotIn('OWNER_PASSWORD',(self.target/'etc/drevanta/server.env').read_text());self.assertIn('OnUnitActiveSec=1h',(self.target/'etc/systemd/system/drevanta-renew.timer').read_text())
    def test_tls_failure_does_not_issue_claim_and_retry_preserves_data(self):
        self.failed_tls=True
        with self.assertRaisesRegex(RuntimeError,'HTTPS setup stopped: HTTP validation unreachable'):self.install()
        self.assertFalse(any('claim'in argv for argv,_ in self.calls));sentinel=self.target/'var/lib/drevanta/control-plane/retained';sentinel.write_text('keep');self.failed_tls=False
        (self.package/'release.json').write_text(json.dumps({'version':'0.3.1','sourceCommit':'c'*40}));self.assertIn('#claim=',self.install());self.assertEqual(sentinel.read_text(),'keep');self.assertEqual((self.target/'opt/drevanta/current').resolve().name,'0.3.1-linux-x64')
    def test_claimed_install_does_not_generate_another_claim(self):
        self.install();self.calls=[];self.owner=True;self.assertIn('already installed',self.install());self.assertEqual(self.calls,[])
    def test_unmanaged_installation_is_preserved(self):
        legacy=self.target/'opt/drevanta';legacy.mkdir(parents=True);(legacy/'customer-file').write_text('keep')
        with self.assertRaisesRegex(RuntimeError,'preserved'):self.install()
        self.assertEqual((legacy/'customer-file').read_text(),'keep');self.assertEqual(self.calls,[])
    def test_https_command_preserves_the_actual_stderr_in_terminal_and_private_log(self):
        value=installer.Installer(self.package,'b'*64,root=self.target);reason='Another site owns the default HTTPS listener (/etc/nginx/conf.d/customer.conf). Its configuration was preserved.'
        with patch.object(installer.subprocess,'run',return_value=SimpleNamespace(returncode=1,stdout='',stderr=reason)):
            with self.assertRaisesRegex(RuntimeError,'default HTTPS listener'):value.command(['python3','console_tls.py'],diagnostic=True)
        self.assertIn(reason,value.log.read_text())
if __name__=='__main__':unittest.main()

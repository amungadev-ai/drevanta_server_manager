import hashlib
import importlib.util
import json
import os
import pathlib
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

BASE=pathlib.Path(__file__).parents[1]
sys.path.insert(0,str(BASE));spec=importlib.util.spec_from_file_location('update',BASE/'update.py');update=importlib.util.module_from_spec(spec);spec.loader.exec_module(update);sys.path.pop(0)
class UpdateContract(unittest.TestCase):
    def setUp(self):
        pathlib.Path('var/tests').mkdir(parents=True,exist_ok=True);self.tmp=tempfile.TemporaryDirectory(dir='var/tests');self.root=pathlib.Path(self.tmp.name).resolve();self.host=self.root/'host';self.package=self.root/'package';self.package.mkdir();self.calls=[]
        self.old_version=update.UPGRADE_FROM[-1];self.new_version=update.UPGRADE_TO
        self.old=self.host/('opt/drevanta/releases/'+self.old_version+'-linux-x64');self.old.mkdir(parents=True);(self.old/'VERSION').write_text(self.old_version+'\n');(self.host/'opt/drevanta/current').symlink_to(self.old)
        config=self.host/'etc/drevanta';config.mkdir(parents=True);(config/'install.json').write_text(json.dumps({'format':1,'phase':'installed','version':self.old_version}));(config/'server.env').write_text('DREVANTA_DATA="/var/lib/drevanta/control-plane"\n');(config/'agent.json').write_text('{"serverIP":"95.211.164.33"}')
        self.data=self.host/'var/lib/drevanta/control-plane';self.data.mkdir(parents=True);(self.data/'master.key').write_bytes(b'k'*32);(self.data/'customer-object').write_text('retain')
        connection=sqlite3.connect(self.data/'control.sqlite');connection.execute('CREATE TABLE records (kind TEXT,id TEXT,data TEXT)');connection.execute('INSERT INTO records VALUES (?,?,?)',('owner','owner',json.dumps({'username':'existing-owner','mfaEnabled':True})));connection.commit();connection.close()
        library=self.host/'usr/local/libexec/drevanta';library.mkdir(parents=True)
        names=['server/host-agent.py','server/console_tls.py','server/ssh_host.py','server/mail_tls.py','deploy/management.py','deploy/control_backup.py','runtime/bin/node']
        for name in names:
            path=self.package/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_text('new fixture')
            if name.startswith('server/')or name.endswith('management.py'):(library/path.name).write_text('old fixture')
        (self.package/'VERSION').write_text(self.new_version+'\n');files={str(path.relative_to(self.package)):hashlib.sha256(path.read_bytes()).hexdigest()for path in self.package.rglob('*')if path.is_file()};(self.package/'release.json').write_text(json.dumps({'version':self.new_version,'sourceCommit':'b'*40,'files':files}))
    def tearDown(self):self.tmp.cleanup()
    def command(self,args):self.calls.append(args);return ''
    def updater(self,healthy=True):return update.Updater(self.package,'a'*64,root=self.host,command=self.command,probe=lambda:healthy)
    def owner(self):
        connection=sqlite3.connect(self.data/'control.sqlite');row=connection.execute("SELECT data FROM records WHERE kind='owner'").fetchone();connection.close();return json.loads(row[0])
    def test_update_preserves_owner_mfa_key_and_files_and_creates_private_backup(self):
        with patch('builtins.print'):self.updater().run()
        self.assertEqual((self.host/'opt/drevanta/current').resolve().name,self.new_version+'-linux-x64');self.assertTrue(self.owner()['mfaEnabled']);self.assertEqual((self.data/'master.key').read_bytes(),b'k'*32);self.assertEqual((self.data/'customer-object').read_text(),'retain')
        marker=json.loads((self.host/'etc/drevanta/install.json').read_text());backup=pathlib.Path(marker['updateBackup']);self.assertTrue((backup/'control.sqlite').is_file());self.assertEqual((backup/'master.key').stat().st_mode&0o777,0o600);self.assertEqual((backup.parent).stat().st_mode&0o777,0o700)
        self.assertFalse(any('docker'in args or'claim'in args for args in self.calls))
    def test_failed_health_restores_release_and_helpers_without_replacing_customer_database(self):
        with self.assertRaisesRegex(RuntimeError,'previous release'):self.updater(False).run()
        self.assertEqual((self.host/'opt/drevanta/current').resolve(),self.old);self.assertEqual((self.host/'usr/local/libexec/drevanta/console_tls.py').read_text(),'old fixture');self.assertEqual(self.owner()['username'],'existing-owner');self.assertEqual(json.loads((self.host/'etc/drevanta/install.json').read_text())['version'],self.old_version)
    def test_active_jobs_block_before_any_service_is_stopped(self):
        connection=sqlite3.connect(self.data/'control.sqlite');connection.execute('INSERT INTO records VALUES (?,?,?)',('operation','job',json.dumps({'state':'running'})));connection.commit();connection.close()
        with self.assertRaisesRegex(RuntimeError,'Wait for queued/running'):self.updater().run()
        self.assertEqual(self.calls,[]);self.assertEqual((self.host/'opt/drevanta/current').resolve(),self.old)
    def test_same_version_staged_with_different_bytes_is_rejected(self):
        updater=self.updater();target=self.host/('opt/drevanta/releases/'+self.new_version+'-linux-x64');target.mkdir();(target/'release.json').write_text('{}')
        with self.assertRaisesRegex(RuntimeError,'different package'):updater.run()
        self.assertEqual(self.calls,[])
    def test_read_only_root_inspection_restores_service_access_to_sqlite_sidecars(self):
        path=self.data/'control.sqlite-wal';path.write_bytes(b'retained journal');path.chmod(0o640);self.updater().restore_sidecars(self.data);self.assertEqual(path.read_bytes(),b'retained journal');self.assertEqual(path.stat().st_mode&0o777,0o600);self.assertEqual(path.stat().st_uid,(self.data/'control.sqlite').stat().st_uid)
if __name__=='__main__':unittest.main()

#!/usr/bin/env python3
"""Verified package update; retain ownership, keys, resources and serving applications."""
import argparse
import datetime
import hashlib
import json
import os
import pathlib
import shutil
import sqlite3
import subprocess
import sys
import time
import urllib.request
from install import atomic, BACKUP_SERVICE, BACKUP_TIMER
# The migration window this release accepts: every version that may update
# directly to UPGRADE_TO. Each release reviews and re-declares both lines.
UPGRADE_FROM=['0.3.0','0.3.1','0.4.0','0.5.0','0.6.0','0.7.0','0.7.1','0.7.2','0.7.3','0.8.0','0.8.1','0.8.2','0.8.3','0.8.4','0.8.5','0.8.6','0.8.7','0.8.8','0.8.9','0.9.0','0.9.1','0.9.2','0.9.3','0.9.4','0.9.5','0.9.6','0.9.7','0.9.8','0.9.9','0.9.10','0.9.11','0.9.12']
UPGRADE_TO='0.9.13'

class Updater:
    def __init__(self,package,digest,root='/',command=None,probe=None):
        self.root=pathlib.Path(root).resolve();self.package=pathlib.Path(package).resolve();self.meta=json.loads((self.package/'release.json').read_text());self.digest=digest;self.external_command=command;self.external_probe=probe
    def path(self,name):return self.root/name.lstrip('/')
    def command(self,args):
        if self.external_command:return self.external_command(args)
        result=subprocess.run(args,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=330,check=False)
        if result.returncode:raise RuntimeError(result.stdout[-1800:]or'Update service step failed.')
        return result.stdout
    def healthy(self):
        if self.external_probe:return self.external_probe()
        try:
            with urllib.request.urlopen('http://127.0.0.1:8787/healthz',timeout=3)as response:return json.load(response).get('service')=='drevanta-control-plane'
        except Exception:return False
    def metadata(self):
        configured='/var/lib/drevanta/control-plane';environment=self.path('/etc/drevanta/server.env')
        if environment.exists():
            for line in environment.read_text().splitlines():
                key,separator,value=line.partition('=')
                if key=='DREVANTA_DATA'and separator:configured=json.loads(value)
        if not isinstance(configured,str)or not configured.startswith('/'):raise RuntimeError('The configured data directory must be absolute.')
        directory=self.path(configured);connection=sqlite3.connect('file:'+str(directory/'control.sqlite')+'?mode=ro',uri=True)
        return directory,connection
    def restore_sidecars(self,directory):
        database=directory/'control.sqlite';account=database.stat()
        for suffix in ['-wal','-shm']:
            path=database.with_name(database.name+suffix)
            if path.exists():
                if path.is_symlink():raise RuntimeError('The SQLite sidecar cannot be a symbolic link.')
                os.chown(path,account.st_uid,account.st_gid,follow_symlinks=False);path.chmod(0o600)
    def check_idle(self):
        directory,connection=self.metadata()
        try:
            owner=connection.execute("SELECT data FROM records WHERE kind='owner' AND id='owner'").fetchone()
            if not owner:raise RuntimeError('Finish first-run setup before updating, or rerun the normal installer to resume it.')
            for row in connection.execute("SELECT data FROM records WHERE kind IN ('operation','setupTask')"):
                if json.loads(row[0]).get('state')in ['queued','running']:raise RuntimeError('Wait for queued/running operations to finish before updating.')
        finally:connection.close();self.restore_sidecars(directory)
    def run(self):
        marker=self.path('/etc/drevanta/install.json');current=self.path('/opt/drevanta/current')
        if not marker.is_file()or not current.is_symlink():raise RuntimeError('This updater requires an existing packaged installation.')
        installation=json.loads(marker.read_text());previous=current.resolve();old_version=(previous/'VERSION').read_text().strip()
        if installation.get('format')!=1 or installation.get('phase')!='installed':raise RuntimeError('Resume the unfinished installer before using update.')
        if not previous.is_relative_to(self.path('/opt/drevanta/releases')):raise RuntimeError('The selected release is outside the managed release directory.')
        if old_version==self.meta['version']:print('Drevanta '+old_version+' is already installed.');return
        if old_version not in UPGRADE_FROM or self.meta['version']!=UPGRADE_TO:raise RuntimeError('This release supports updates from 0.3.0 through '+UPGRADE_FROM[-1]+' to '+UPGRADE_TO+'. Other migrations need a reviewed updater.')
        self.check_idle();target=self.path('/opt/drevanta/releases')/(self.meta['version']+'-linux-x64')
        if target.exists():
            if(target/'release.json').read_bytes()!=(self.package/'release.json').read_bytes():raise RuntimeError('A different package already uses this version.')
            for name,digest in self.meta['files'].items():
                if hashlib.sha256((target/name).read_bytes()).hexdigest()!=digest:raise RuntimeError('The staged release failed integrity verification.')
        else:
            temporary=target.with_name('.update-'+str(os.getpid()));shutil.copytree(self.package,temporary)
            for path in [temporary,*temporary.rglob('*')]:
                if path.is_symlink():raise RuntimeError('Release links are not allowed.')
                path.chmod(0o755 if path.is_dir()or path==temporary/'runtime/bin/node'else 0o644)
            os.replace(temporary,target)
        self.command([str(target/'runtime/bin/node'),'-e','require("node:sqlite")'])
        stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ');backup=self.path('/var/lib/drevanta-updates')/stamp;backup.mkdir(parents=True,mode=0o700);backup.parent.chmod(0o700);backup.chmod(0o700)
        saved=[];stopped=False
        try:
            self.command(['systemctl','stop','drevanta']);stopped=True;self.check_idle()
            directory,connection=self.metadata()
            try:
                destination=sqlite3.connect(backup/'control.sqlite');connection.backup(destination);destination.close();(backup/'control.sqlite').chmod(0o600)
            finally:connection.close();self.restore_sidecars(directory)
            shutil.copyfile(directory/'master.key',backup/'master.key');(backup/'master.key').chmod(0o600)
            for name in ['/etc/drevanta/server.env','/etc/drevanta/agent.json','/etc/drevanta/install.json','/usr/local/libexec/drevanta/host-agent.py','/usr/local/libexec/drevanta/console_tls.py','/usr/local/libexec/drevanta/management.py','/usr/local/libexec/drevanta/ssh_host.py','/usr/local/libexec/drevanta/mail_tls.py']:
                path=self.path(name)
                if path.exists():
                    snapshot=backup/name.lstrip('/');snapshot.parent.mkdir(parents=True,mode=0o700,exist_ok=True);shutil.copyfile(path,snapshot);snapshot.chmod(0o600);saved.append((path,snapshot,path.stat().st_mode&0o777))
            for name in ['host-agent.py','console_tls.py','ssh_host.py','mail_tls.py']:shutil.copyfile(target/'server'/name,self.path('/usr/local/libexec/drevanta')/name)
            shutil.copyfile(target/'deploy/management.py',self.path('/usr/local/libexec/drevanta/management.py'))
            shutil.copyfile(target/'deploy/control_backup.py',self.path('/usr/local/libexec/drevanta/control_backup.py'))
            for name,text in [('drevanta-backup.service',BACKUP_SERVICE),('drevanta-backup.timer',BACKUP_TIMER)]:atomic(self.path('/etc/systemd/system/'+name),text,0o644)
            atomic(self.path('/usr/local/bin/drevanta-client'),'#!/usr/bin/env bash\nexec /opt/drevanta/current/runtime/bin/node /opt/drevanta/current/server/cli.mjs "$@"\n',0o755)
            link=current.with_name('current.next');link.unlink(missing_ok=True);link.symlink_to(target);os.replace(link,current)
            if current.resolve()!=target:raise RuntimeError('The current release symlink did not land on the staged release.')
            self.command(['systemctl','daemon-reload']);self.command(['systemctl','restart','drevanta-agent']);self.command(['systemctl','start','drevanta'])
            healthy=False
            for attempt in range(30):
                if self.healthy():healthy=True;break
                if not self.external_probe:time.sleep(1)
            if not healthy:raise RuntimeError('The new console did not pass its health check.')
            self.command(['systemctl','enable','--now','drevanta-backup.timer'])
            try:self.command(['systemctl','start','drevanta-backup.service'])
            except Exception as backup_error:print('The first scheduled backup needs attention: '+str(backup_error))
            installation.update({'version':self.meta['version'],'sourceCommit':self.meta['sourceCommit'],'archiveSha256':self.digest,'previousVersion':old_version,'updatedAt':stamp,'updateBackup':str(backup)})
            atomic(marker,json.dumps(installation));print('Updated Drevanta '+old_version+' → '+self.meta['version']+'.');print('Administrator, MFA, secrets and application data retained.');print('Metadata backup: '+str(backup));print('Open your console and sign in. No new claim link is issued.')
        except Exception as error:
            if stopped:
                self.command(['systemctl','stop','drevanta'])
                for path,snapshot,mode in saved:shutil.copyfile(snapshot,path);path.chmod(mode)
                link=current.with_name('current.rollback');link.unlink(missing_ok=True);link.symlink_to(previous);os.replace(link,current)
                self.command(['systemctl','restart','drevanta-agent']);self.command(['systemctl','start','drevanta'])
            raise RuntimeError('Update stopped and the previous release was selected. Saved application data was retained. '+str(error))from error
def main():
    if os.geteuid()!=0:raise RuntimeError('Run updates in your root SSH session.')
    parser=argparse.ArgumentParser();parser.add_argument('--package',required=True);parser.add_argument('--archive-sha',required=True);args=parser.parse_args();Updater(args.package,args.archive_sha).run()
if __name__=='__main__':
    os.umask(0o077)
    try:main()
    except Exception as error:print('Drevanta update paused: '+str(error),file=sys.stderr);sys.exit(1)

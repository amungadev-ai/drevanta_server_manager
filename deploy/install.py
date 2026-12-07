#!/usr/bin/env python3
"""Install the verified package. No source compilation or terminal account prompts."""
import argparse
import ipaddress
import json
import os
import pathlib
import pwd
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
SERVICE='''[Unit]
Description=Drevanta server manager
After=network-online.target docker.service drevanta-agent.service
Wants=network-online.target
[Service]
Type=simple
User=drevanta
Group=drevanta
SupplementaryGroups=docker
WorkingDirectory=/opt/drevanta/current
EnvironmentFile=/etc/drevanta/server.env
ExecStart=/opt/drevanta/current/runtime/bin/node /opt/drevanta/current/server/main.mjs
Restart=on-failure
RestartSec=5
TimeoutStopSec=300
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/drevanta
MemoryMax=1G
[Install]
WantedBy=multi-user.target
'''
AGENT='''[Unit]
Description=Drevanta restricted HTTPS agent
After=nginx.service docker.service
[Service]
ExecStart=/usr/bin/python3 /usr/local/libexec/drevanta/host-agent.py
Restart=on-failure
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
'''
RENEW_SERVICE='''[Unit]
Description=Renew Drevanta managed HTTPS certificates
After=network-online.target docker.service nginx.service
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /usr/local/libexec/drevanta/console_tls.py renew
UMask=0077
'''
RENEW_TIMER='''[Unit]
Description=Check Drevanta certificate renewal every hour
[Timer]
OnBootSec=5min
OnUnitActiveSec=1h
RandomizedDelaySec=10min
Persistent=true
[Install]
WantedBy=timers.target
'''
BACKUP_SERVICE='''[Unit]
Description=Back up Drevanta control data and configuration
After=drevanta.service
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /usr/local/libexec/drevanta/control_backup.py
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
'''
BACKUP_TIMER='''[Unit]
Description=Run the Drevanta control backup daily
[Timer]
OnBootSec=10min
OnCalendar=daily
RandomizedDelaySec=15min
Persistent=true
[Install]
WantedBy=timers.target
'''
def atomic(path,text,mode=0o600):
    path.parent.mkdir(mode=0o755,parents=True,exist_ok=True);descriptor,temporary=tempfile.mkstemp(prefix='.drevanta-',dir=path.parent)
    try:
        with os.fdopen(descriptor,'w')as output:output.write(text)
        os.chmod(temporary,mode);os.replace(temporary,path)
    finally:
        if os.path.exists(temporary):os.unlink(temporary)
class Installer:
    def __init__(self,package,archive_sha,address=None,scanner=False,root='/',command=None,probe=None):
        self.package=pathlib.Path(package).resolve();self.meta=json.loads((self.package/'release.json').read_text());self.sha=archive_sha;self.address=address;self.scanner=scanner;self.root=pathlib.Path(root).resolve();self.external_command=command;self.external_probe=probe
        self.log=self.path('/var/log/drevanta-install.log');self.log.parent.mkdir(parents=True,exist_ok=True);self.log.touch(mode=0o600,exist_ok=True);self.log.chmod(0o600)
    def path(self,value):return self.root/value.lstrip('/')
    def command(self,argv,sensitive=False,timeout=900,diagnostic=False):
        if self.external_command:return self.external_command(argv,sensitive=sensitive)
        with self.log.open('a')as log:
            log.write('\n$ '+' '.join(argv)+'\n');log.flush()
            result=subprocess.run(argv,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE if diagnostic else log,timeout=timeout,env={**os.environ,'DEBIAN_FRONTEND':'noninteractive','NEEDRESTART_MODE':'a'},text=True,check=False)
            if not sensitive:log.write(result.stdout)
            if diagnostic and result.stderr:log.write(result.stderr)
            if result.returncode:
                if diagnostic and not sensitive:raise RuntimeError((result.stderr.strip()or result.stdout.strip()or'A preparation step failed.')[-1800:])
                raise RuntimeError('A preparation step failed. Details: /var/log/drevanta-install.log')
            return result.stdout.strip()
    def probe(self,path):
        if self.external_probe:return self.external_probe(path)
        try:
            with urllib.request.urlopen('http://127.0.0.1:8787'+path,timeout=3)as response:return json.load(response)
        except Exception:return None
    def own(self,path,account):os.chown(path,account.pw_uid,account.pw_gid)
    def step(self,label,function):
        print(label+'…',flush=True);result=function();print('  ✓ '+label,flush=True);return result
    def detect_ip(self):
        candidates=[]
        try:candidates=[route.get('prefsrc')for route in json.loads(self.command(['/usr/sbin/ip','-j','-4','route','get','1.1.1.1']))]
        except Exception:pass
        if not candidates:
            try:candidates=[record.get('local')for interface in json.loads(self.command(['/usr/sbin/ip','-j','-4','address','show','scope','global']))for record in interface.get('addr_info',[])]
            except Exception:pass
        for candidate in candidates:
            try:
                if ipaddress.ip_address(candidate).is_global:return candidate
            except ValueError:pass
        with urllib.request.urlopen('https://api.ipify.org',timeout=15)as response:candidate=response.read(100).decode().strip()
        address=ipaddress.ip_address(candidate)
        if address.version!=4 or not address.is_global:raise RuntimeError('Could not detect the public IP. Run the installer with --ip YOUR_PUBLIC_IP.')
        return candidate
    def install(self):
        marker=self.path('/etc/drevanta/install.json');existing=json.loads(marker.read_text())if marker.exists()else None
        if existing and existing.get('format')!=1:raise RuntimeError('Existing installation metadata needs review.')
        status=self.probe('/api/v1/status')
        if existing and status and status.get('initialized'):
            print('Drevanta is already installed: '+existing.get('address',status.get('publicURL','')));print('Sign in with your administrator account. Existing data was preserved.');return
        if not existing:
            for value in ['/opt/drevanta','/etc/drevanta/server.env','/etc/drevanta/agent.json','/etc/systemd/system/drevanta.service','/etc/systemd/system/drevanta-agent.service','/etc/nginx/conf.d/drevanta-upgrade.conf']:
                if self.path(value).exists():raise RuntimeError('Existing Drevanta files were preserved. Review the recovery guide before migrating them.')
            if status:raise RuntimeError('A different console is using the local API port. No configuration was replaced.')
            existing={'format':1,'phase':'preparing'};atomic(marker,json.dumps(existing))
        self.step('Preparing required server services',lambda:(self.command(['apt-get','update','-qq']),self.command(['apt-get','install','-y','--no-install-recommends','nginx','docker.io','openssh-server','python3','ca-certificates','curl','openssl','iproute2','libstdc++6','libatomic1'])))
        self.address=self.address or existing.get('serverIP')or self.detect_ip();address=ipaddress.ip_address(self.address)
        if address.version!=4 or not address.is_global:raise RuntimeError('Use this server’s public IPv4 address.')
        public_url='https://'+self.address;existing.update({'version':self.meta['version'],'sourceCommit':self.meta['sourceCommit'],'archiveSha256':self.sha,'serverIP':self.address,'address':public_url});atomic(marker,json.dumps(existing))
        try:account=pwd.getpwnam('drevanta')
        except KeyError:
            self.command(['useradd','--system','--user-group','--create-home','--home-dir','/var/lib/drevanta','--shell','/usr/sbin/nologin','drevanta']);account=pwd.getpwnam('drevanta')
        if account.pw_dir!='/var/lib/drevanta':raise RuntimeError('An unrelated drevanta system account exists. It was not changed.')
        self.command(['usermod','-aG','docker','drevanta'])
        for name in ['/var/lib/drevanta','/var/lib/drevanta/control-plane']:
            path=self.path(name);path.mkdir(mode=0o700,parents=True,exist_ok=True);path.chmod(0o700);self.own(path,account)
        config=self.path('/etc/drevanta');config.mkdir(parents=True,exist_ok=True);config.chmod(0o700)
        releases=self.path('/opt/drevanta/releases');releases.mkdir(mode=0o755,parents=True,exist_ok=True);self.path('/opt/drevanta').chmod(0o755);releases.chmod(0o755);target=releases/(self.meta['version']+'-linux-x64')
        if not target.exists():
            incoming=releases/('.incoming-'+str(os.getpid()));shutil.copytree(self.package,incoming)
            for path in [incoming,*incoming.rglob('*')]:
                if path.is_symlink():raise RuntimeError('A release may not contain symbolic links.')
                path.chmod(0o755 if path.is_dir()or str(path.relative_to(incoming))=='runtime/bin/node'else 0o644)
            os.rename(incoming,target)
        elif(target/'release.json').read_bytes()!=(self.package/'release.json').read_bytes():raise RuntimeError('This version exists with different content. Publish a new release version.')
        current=self.path('/opt/drevanta/current');next_link=current.with_name('current.next');next_link.unlink(missing_ok=True);next_link.symlink_to(target);os.replace(next_link,current)
        self.step('Checking the bundled application runtime',lambda:self.command([str(current/'runtime/bin/node'),'-e','if(Number(process.versions.node.split(".")[0])<24)process.exit(1);require("node:sqlite")']))
        library=self.path('/usr/local/libexec/drevanta');library.mkdir(mode=0o755,parents=True,exist_ok=True);library.chmod(0o755);library.parent.chmod(0o755)
        for name in ['host-agent.py','console_tls.py','ssh_host.py','mail_tls.py']:shutil.copyfile(current/'server'/name,library/name);(library/name).chmod(0o644)
        shutil.copyfile(current/'deploy/management.py',library/'management.py');(library/'management.py').chmod(0o644)
        shutil.copyfile(current/'deploy/control_backup.py',library/'control_backup.py');(library/'control_backup.py').chmod(0o644)
        atomic(self.path('/usr/local/bin/drevanta'),'#!/usr/bin/env bash\nexec /usr/bin/python3 /usr/local/libexec/drevanta/management.py "$@"\n',0o755)
        atomic(self.path('/usr/local/bin/drevanta-client'),'#!/usr/bin/env bash\nexec /opt/drevanta/current/runtime/bin/node /opt/drevanta/current/server/cli.mjs "$@"\n',0o755)
        agent_path=config/'agent.json';agent=json.loads(agent_path.read_text())if agent_path.exists()else{};agent.update({'controlUser':'drevanta','serverIP':self.address,'certbotImage':self.meta.get('certbotImage','docker.io/certbot/certbot:v5.10.0'),'reservedHostnames':sorted(set(agent.get('reservedHostnames',[])+[self.address]))});atomic(agent_path,json.dumps(agent))
        environment_path=config/'server.env';environment={}
        if not environment_path.exists():environment['DREVANTA_VOLUME_NAMESPACE']=secrets.token_hex(8)
        if environment_path.exists():
            for line in environment_path.read_text().splitlines():
                key,separator,value=line.partition('=')
                if separator:environment[key]=json.loads(value)
        environment.update({'DREVANTA_DATA':'/var/lib/drevanta/control-plane','DREVANTA_STATIC':'/opt/drevanta/current/ui','DREVANTA_PUBLIC_URL':public_url,'DREVANTA_SERVER_IP':self.address,'DREVANTA_ENABLE_HOST':'1','DREVANTA_PROXY_SOCKET':'/run/drevanta-agent/control.sock','HOST':'127.0.0.1','PORT':'8787'});environment.pop('DREVANTA_OWNER_PASSWORD',None);environment.pop('DREVANTA_OWNER_USERNAME',None)
        if self.scanner:
            self.step('Preparing optional file scanning',lambda:self.command(['apt-get','install','-y','--no-install-recommends','clamav-daemon','clamav-freshclam']));self.command(['usermod','-aG','clamav','drevanta']);self.command(['systemctl','enable','--now','clamav-freshclam','clamav-daemon']);environment['DREVANTA_SCANNER']='clamdscan'
        atomic(environment_path,'\n'.join(key+'='+json.dumps(value)for key,value in environment.items())+'\n')
        atomic(self.path('/etc/nginx/conf.d/drevanta-upgrade.conf'),"# Drevanta application WebSocket upgrade mapping.\nmap $http_upgrade $drevanta_upgrade { default upgrade; '' close; }\n",0o644)
        for name,text in [('drevanta.service',SERVICE),('drevanta-agent.service',AGENT),('drevanta-renew.service',RENEW_SERVICE),('drevanta-renew.timer',RENEW_TIMER),('drevanta-backup.service',BACKUP_SERVICE),('drevanta-backup.timer',BACKUP_TIMER)]:atomic(self.path('/etc/systemd/system/'+name),text,0o644)
        for command in [['systemctl','daemon-reload'],['systemctl','enable','--now','docker','nginx','drevanta-agent'],['systemctl','restart','drevanta-agent'],['systemctl','enable','--now','drevanta'],['systemctl','restart','drevanta']]:self.command(command)
        healthy=False
        for attempt in range(30):
            if self.probe('/healthz'):healthy=True;break
            time.sleep(1)
        if not healthy:raise RuntimeError('The console did not become healthy. Run “drevanta logs”. Configuration was preserved.')
        self.step('Preparing automatic IP HTTPS',lambda:self.command(['/usr/bin/docker','pull',agent['certbotImage']]))
        firewall=self.path('/usr/sbin/ufw')
        firewall_note='The host firewall (UFW) is inactive. Drevanta serves ports 80 and 443 only; consider "ufw allow 22,80,443/tcp" and "ufw enable" at your provider or host level.'
        if firewall.exists()and'Status: active'in self.command([str(firewall),'status']):self.command([str(firewall),'allow','80/tcp']);self.command([str(firewall),'allow','443/tcp']);firewall_note=None
        try:self.step('Verifying public HTTPS',lambda:self.command(['/usr/bin/python3',str(library/'console_tls.py'),'configure-ip',self.address],timeout=420,diagnostic=True))
        except Exception as error:raise RuntimeError('HTTPS setup stopped: '+str(error)+'\nSaved state was preserved. Correct the reported cause, then rerun the installer. Details: /var/log/drevanta-install.log')from error
        self.command(['systemctl','enable','--now','drevanta-renew.timer']);self.command(['systemctl','enable','--now','drevanta-backup.timer']);existing['phase']='installed';atomic(marker,json.dumps(existing))
        claim=self.command(['runuser','-u','drevanta','--',str(current/'runtime/bin/node'),str(current/'server/setup-cli.mjs'),'claim','--directory','/var/lib/drevanta/control-plane','--server-ip',self.address,'--public-url',public_url],sensitive=True)
        if not claim.startswith(public_url+'/#claim=dv_claim_')or'\n'in claim:raise RuntimeError('The console is ready, but the claim link was not generated. Run “drevanta claim” over SSH.')
        print('\nDrevanta is ready. Open this private link to finish setup:\n\n'+claim+'\n\nCreate your administrator account and finish setup in your browser.\nIf you lose the link, run: drevanta claim\n',flush=True)
        if firewall_note:print(firewall_note,flush=True)
def main():
    if os.geteuid()!=0:raise RuntimeError('Run this installer in your root SSH session.')
    parser=argparse.ArgumentParser();parser.add_argument('--package',required=True);parser.add_argument('--archive-sha',required=True);parser.add_argument('--ip');parser.add_argument('--with-scanner',action='store_true');args=parser.parse_args();Installer(args.package,args.archive_sha,args.ip,args.with_scanner).install()
if __name__=='__main__':
    os.umask(0o077)
    try:main()
    except Exception as error:print('Drevanta installation paused: '+str(error),file=sys.stderr);sys.exit(1)

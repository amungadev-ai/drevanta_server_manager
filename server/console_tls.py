#!/usr/bin/env python3
"""Root-owned HTTPS adapter; accepts validated console addresses, never shell text."""
import datetime
import ipaddress
import json
import os
import pathlib
import re
import shlex
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT=pathlib.Path('/var/lib/drevanta-agent')
ACME=ROOT/'acme'
CONFIG=pathlib.Path('/etc/drevanta/agent.json')
NGINX=pathlib.Path('/etc/nginx/conf.d')
CERTIFICATES=pathlib.Path('/etc/letsencrypt/live')
CERTBOT_IMAGE='docker.io/certbot/certbot:v5.10.0'
HEADER='# Drevanta managed console route.'
def run(arguments, timeout=240):
    result=subprocess.run(arguments,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=timeout,check=False)
    if result.returncode:raise RuntimeError(f'{arguments[0]} failed: {result.stdout[-1800:]}')
    return result.stdout
def atomic(path,text,mode=0o600):
    path.parent.mkdir(parents=True,exist_ok=True);descriptor,temporary=tempfile.mkstemp(prefix='.drevanta-',dir=path.parent)
    try:
        with os.fdopen(descriptor,'w')as output:output.write(text)
        os.chmod(temporary,mode);os.replace(temporary,path)
    finally:
        if os.path.exists(temporary):os.unlink(temporary)
def reload_nginx():
    run(['/usr/sbin/nginx','-t'],20);run(['/usr/bin/systemctl','reload','nginx'],30)
def certbot(arguments):
    for path in [ROOT,ACME]:path.mkdir(parents=True,mode=0o755,exist_ok=True);path.chmod(0o755)
    pathlib.Path('/etc/letsencrypt').mkdir(mode=0o700,exist_ok=True);pathlib.Path('/var/log/letsencrypt').mkdir(mode=0o700,exist_ok=True)
    config=json.loads(CONFIG.read_text())if CONFIG.exists()else{};image=config.get('certbotImage',CERTBOT_IMAGE)
    if not re.fullmatch(r'(?:docker.io/)?certbot/certbot(?:@sha256:[a-f0-9]{64}|:v5\.10\.0)',image):raise ValueError('Use the verified Certbot image from the release.')
    return run(['/usr/bin/docker','run','--rm','--network','host','--mount','type=bind,src=/etc/letsencrypt,dst=/etc/letsencrypt','--mount',f'type=bind,src={ACME},dst={ACME}','--mount','type=bind,src=/var/log/letsencrypt,dst=/var/log/letsencrypt',image,*arguments],300)
def validate(identifier,is_ip=False):
    if is_ip:
        address=ipaddress.ip_address(identifier)
        if address.version!=4 or not address.is_global:raise ValueError('Use this VPS’s public IPv4 address.')
    elif not isinstance(identifier,str)or len(identifier)>253 or not re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}',identifier):raise ValueError('Invalid console hostname.')
    return identifier
def certificate_name(identifier,is_ip=False):return 'drevanta-console-'+('ip-'if is_ip else'')+identifier
def configuration(identifier,name,is_ip=False,tls=False):
    challenge=f'location ^~ /.well-known/acme-challenge/ {{ root {ACME}; }}'
    if not tls:return f'{HEADER}\nserver {{ listen 80; server_name {identifier}; {challenge} location / {{ return 503; }} }}\n'
    default=' default_server'if is_ip else''
    return f'''{HEADER}
server {{
 listen 80; server_name {identifier};
 {challenge}
 location / {{ return 308 https://{identifier}$request_uri; }}
}}
server {{
 listen 443 ssl{default}; server_name {identifier};
 ssl_certificate {CERTIFICATES}/{name}/fullchain.pem;
 ssl_certificate_key {CERTIFICATES}/{name}/privkey.pem;
 ssl_protocols TLSv1.2 TLSv1.3;
 add_header X-Drevanta-Console 1 always;
 client_max_body_size 50m;
 location / {{
  proxy_pass http://127.0.0.1:8787;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto https;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_read_timeout 180s;
 }}
}}
'''
def nginx_directives(inventory):
    """Read active directives, keeping nginx -T source boundaries and quoted text."""
    files=[(None,[])]
    for line in inventory.splitlines():
        if line.startswith('# configuration file '):files.append((line[len('# configuration file '):].rstrip(':'),[]))
        else:files[-1][1].append(line)
    for source,lines in files:
        lexer=shlex.shlex('\n'.join(lines),posix=True,punctuation_chars='{};');lexer.whitespace_split=True;lexer.commenters='#';words=[]
        for token in lexer:
            if all(character in '{};'for character in token):
                if words:yield source,words
                words=[]
            else:words.append(token)
        if words:yield source,words
def assert_available(identifier,owned,is_ip=False):
    inventory=run(['/usr/sbin/nginx','-T'],20)
    for source,words in nginx_directives(inventory):
        if source==str(owned):continue
        if words[0]=='server_name'and identifier in words[1:]:raise ValueError(f'This address belongs to another Nginx site ({source}). Its configuration was preserved.')
        if is_ip and words[0]=='listen'and len(words)>2 and words[1].rsplit(':',1)[-1]in ['443','https']and'default_server'in words[2:]:raise ValueError(f'Another site owns the default HTTPS listener ({source}). Its configuration was preserved.')
class RecoveryRequired(RuntimeError):recovery_required=True
def configure(identifier,is_ip=False):
    validate(identifier,is_ip);config=json.loads(CONFIG.read_text())
    if is_ip and config.get('serverIP')!=identifier:raise ValueError('This is not the configured server IP.')
    path=NGINX/('drevanta-console-ip.conf'if is_ip else'drevanta-console-domain.conf')
    if path.is_symlink():raise ValueError('The console route cannot be a symbolic link.')
    previous=path.read_text()if path.exists()else None
    if previous is not None and not previous.startswith(HEADER):raise ValueError('Existing unmanaged console configuration was preserved.')
    assert_available(identifier,path,is_ip);name=certificate_name(identifier,is_ip);certificate=CERTIFICATES/name/'fullchain.pem'
    try:
        if not certificate.exists():
            ACME.mkdir(mode=0o755,parents=True,exist_ok=True);ROOT.chmod(0o755);ACME.chmod(0o755)
            atomic(path,configuration(identifier,name,is_ip));reload_nginx()
            args=['certonly','--webroot','--webroot-path',str(ACME),'--cert-name',name,'--non-interactive','--agree-tos','--register-unsafely-without-email','--no-directory-hooks']
            args+=['--ip-address',identifier,'--required-profile','shortlived']if is_ip else['--domain',identifier]
            certbot(args)
        else:
            try:run(['/usr/bin/openssl','x509','-in',str(certificate),'-noout','-checkend','3600'],20)
            except RuntimeError:
                # Resume an interrupted installation even if its first certificate expired.
                ACME.mkdir(mode=0o755,parents=True,exist_ok=True);ROOT.chmod(0o755);ACME.chmod(0o755)
                atomic(path,configuration(identifier,name,is_ip));reload_nginx()
                certbot(['renew','--cert-name',name,'--non-interactive','--no-directory-hooks'])
        run(['/usr/bin/openssl','x509','-in',str(certificate),'-noout','-checkend','3600'],20)
        run(['/usr/bin/openssl','x509','-in',str(certificate),'-noout','-checkip'if is_ip else'-checkhost',identifier],20)
        atomic(path,configuration(identifier,name,is_ip,True));reload_nginx()
        problem=None
        for _ in range(5):
            try:
                with urllib.request.urlopen('https://'+identifier+'/healthz',timeout=15)as response:
                    if response.status==200 and response.headers.get('X-Drevanta-Console')=='1'and json.load(response).get('service')=='drevanta-control-plane':problem=None;break
                    problem=RuntimeError('Public HTTPS console verification failed.')
            except Exception as error:
                # A graceful nginx reload lets previous workers accept handshakes for a moment; retry until the new route serves.
                problem=error
            time.sleep(2)
        if problem is not None:raise problem
        config['reservedHostnames']=sorted(set(config.get('reservedHostnames',[])+[identifier]));active=[item for item in config.get('consoleCertificates',[])if item.startswith('drevanta-console-ip-')!=is_ip];config['consoleCertificates']=sorted(set(active+[name]));atomic(CONFIG,json.dumps(config))
        expires=datetime.datetime.strptime(run(['/usr/bin/openssl','x509','-in',str(certificate),'-noout','-enddate'],20).strip().removeprefix('notAfter='),'%b %d %H:%M:%S %Y %Z').replace(tzinfo=datetime.timezone.utc).isoformat()
        return {'ok':True,'tls':True,'url':'https://'+identifier,'certificate':name,'expiresAt':expires}
    except Exception as original:
        try:
            if previous is None:path.unlink(missing_ok=True)
            else:atomic(path,previous)
            reload_nginx()
        except Exception as recovery:raise RecoveryRequired('Console proxy recovery needs administrator attention: '+str(recovery))from original
        raise
def renew():
    config=json.loads(CONFIG.read_text());names=set(config.get('consoleCertificates',[]));routes=ROOT/'routes'
    mail_path=ROOT/'mail.json';mail=None;mail_before=None
    if mail_path.exists():
        mail=json.loads(mail_path.read_text());hostname=validate(mail['hostname'])
        if mail['certificateName']!='drevanta-mail-'+hostname:raise ValueError('Invalid managed mail certificate name.')
        names.add(mail['certificateName']);mail_certificate=CERTIFICATES/mail['certificateName']/'fullchain.pem'
        if mail_certificate.exists():mail_before=mail_certificate.read_bytes()
    if routes.exists():
        for route in routes.glob('application_*.json'):names.add(validate(json.loads(route.read_text())['hostname']))
    errors=[]
    for name in sorted(names):
        if not re.fullmatch(r'[a-zA-Z0-9.-]+',name):raise ValueError('Invalid managed certificate name.')
        try:certbot(['renew','--cert-name',name,'--non-interactive','--no-directory-hooks','--quiet'])
        except Exception as error:errors.append(str(error))
    reload_nginx()
    if mail and mail_certificate.exists()and mail_certificate.read_bytes()!=mail_before:
        try:container=json.loads(run(['/usr/bin/docker','inspect','drevanta-mail'],20))[0]
        except RuntimeError as error:
            if 'No such object'not in str(error):errors.append(str(error))
        else:
            labels=container['Config'].get('Labels')or{}
            if labels.get('drevanta.mail')!='true'or labels.get('drevanta.managed')!='true':errors.append('An unmanaged mail container was preserved; renew its TLS manually.')
            elif container['State']['Running']:
                try:run(['/usr/bin/docker','restart','drevanta-mail'],90)
                except Exception as error:errors.append(str(error))
    if errors:raise RuntimeError('Certificate renewal needs attention: '+'; '.join(errors))
if __name__=='__main__':
    os.umask(0o077)
    try:
        if len(sys.argv)==3 and sys.argv[1]=='configure-ip':print(json.dumps(configure(sys.argv[2],True)))
        elif len(sys.argv)==2 and sys.argv[1]=='renew':renew()
        else:raise ValueError('Usage: console_tls.py configure-ip PUBLIC_IPV4 | renew')
    except Exception as error:print(str(error),file=sys.stderr);sys.exit(1)

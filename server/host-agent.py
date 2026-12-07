#!/usr/bin/env python3
"""Narrow privileged reverse-proxy adapter. No shell or arbitrary paths in requests."""
import base64
import json
import os
import pathlib
import pwd
import re
import socket
import socketserver
import struct
import time
import hashlib
import datetime
import urllib.parse
import subprocess
import tempfile
import urllib.request
import urllib.error

ROOT = pathlib.Path('/var/lib/drevanta-agent')
CONFIG = pathlib.Path('/etc/drevanta/agent.json')
SOCKET = pathlib.Path('/run/drevanta-agent/control.sock')
NGINX = pathlib.Path('/etc/nginx/conf.d')
ACME = pathlib.Path('/var/lib/drevanta-agent/acme')
CERTIFICATES = pathlib.Path('/etc/letsencrypt/live')
CUSTOM_CERTIFICATES = pathlib.Path('/var/lib/drevanta-agent/custom-certs')

def validate_request(data, config):
    allowed = {'action', 'applicationId', 'hostname', 'port', 'healthPath', 'redirect', 'certificate', 'privateKey', 'chain'}
    if not isinstance(data, dict) or set(data) - allowed or data['action'] != 'proxy.publish':
        raise ValueError('Unsupported host operation.')
    if not re.fullmatch(r'application_[a-f0-9-]{36}', data['applicationId']):
        raise ValueError('Invalid application ID.')
    hostname = data['hostname']
    if not isinstance(hostname, str) or len(hostname) > 253 or not re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}', hostname):
        raise ValueError('Invalid hostname.')
    if hostname in config.get('reservedHostnames', []):
        raise ValueError('This hostname is reserved for the control plane.')
    if type(data['port']) is not int or not 1024 <= data['port'] <= 65535:
        raise ValueError('Invalid private application port.')
    if not isinstance(data['healthPath'], str) or not re.fullmatch(r'/(?!/)[^\r\n\x00]{0,250}', data['healthPath']):
        raise ValueError('Invalid application health path.')
    if 'redirect' in data:
        redirect = data['redirect']
        if not isinstance(redirect, dict) or set(redirect) != {'url', 'status'} or redirect['status'] not in [301, 302] or not isinstance(redirect['url'], str) or len(redirect['url']) > 2048 or re.search(r'[\x00-\x20"\\$;{}]', redirect['url']):
            raise ValueError('Invalid redirect destination.')
        url = urllib.parse.urlsplit(redirect['url'])
        if url.scheme not in ['http', 'https'] or not url.hostname or url.username or url.password or url.hostname == hostname:
            raise ValueError('Invalid redirect hostname.')
    for field in ['certificate', 'privateKey', 'chain']:
        if field in data:
            value = data[field]
            markers = {'certificate': '-----BEGIN CERTIFICATE-----', 'chain': '-----BEGIN CERTIFICATE-----', 'privateKey': '-----BEGIN PRIVATE KEY'}
            if not isinstance(value, str) or not 16 <= len(value) <= 200_000 or '\x00' in value or markers[field] not in value:
                raise ValueError('Invalid certificate material.')
    return data

def configuration(data, tls=False):
    hostname, port = data['hostname'], data['port']
    challenge = f'location ^~ /.well-known/acme-challenge/ {{ root {ACME}; }}'
    if not tls:
        return f'# Drevanta managed ACME challenge\nserver {{ listen 80; server_name {hostname}; {challenge} location / {{ return 503; }} }}\n'
    certificate = pathlib.Path(data['certificatePath']) if data.get('certificatePath') else CERTIFICATES / hostname
    redirect = data.get('redirect')
    destination = f'return {redirect["status"]} "{redirect["url"]}";' if redirect else f'''proxy_pass http://127.0.0.1:{port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $drevanta_upgrade;
        proxy_read_timeout 180s;'''
    return f'''# Drevanta managed application {data['applicationId']}
server {{
    listen 80;
    server_name {hostname};
    {challenge}
    location / {{ return 308 https://$host$request_uri; }}
}}
server {{
    listen 443 ssl;
    server_name {hostname};
    ssl_certificate {certificate}/fullchain.pem;
    ssl_certificate_key {certificate}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    add_header X-Drevanta-Application {data['applicationId']} always;
    client_max_body_size 20m;
    location / {{
        {destination}
    }}
}}
'''

def run(arguments, timeout=180):
    result = subprocess.run(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout, check=False, text=True)
    if result.returncode:
        raise RuntimeError(f'{arguments[0]} failed: {result.stdout[-1800:]}')
    return result.stdout

def atomic(path, text):
    descriptor, temporary = tempfile.mkstemp(prefix='.drevanta-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w') as output:
            output.write(text)
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)

def reload_nginx():
    run(['/usr/sbin/nginx', '-t'], 20)
    run(['/usr/bin/systemctl', 'reload', 'nginx'], 30)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

class RecoveryRequired(RuntimeError):
    pass

def publish(data, config):
    validate_request(data, config)
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    ACME.mkdir(mode=0o755, parents=True, exist_ok=True)
    os.chmod(ROOT, 0o755)  # Nginx can traverse only the public ACME challenge directory.
    os.chmod(ACME, 0o755)
    metadata = ROOT / 'routes'
    metadata.mkdir(mode=0o700, exist_ok=True)
    for record in metadata.glob('*.json'):
        other = json.loads(record.read_text())
        if other['hostname'] == data['hostname'] and other['applicationId'] != data['applicationId']:
            raise ValueError('This hostname is already assigned to another managed application.')
    suffix = hashlib.sha256(data['hostname'].encode()).hexdigest()[:16]
    base = NGINX / ('drevanta-' + data['applicationId'] + '.conf')
    path = base
    if base.exists() and not re.search(r'\bserver_name\s+' + re.escape(data['hostname']) + r'[;\s]', base.read_text()):
        path = NGINX / ('drevanta-' + data['applicationId'] + '-' + suffix + '.conf')
    if path.is_symlink():
        raise ValueError('The managed proxy configuration cannot be a symbolic link.')
    previous = path.read_text() if path.exists() else None
    if previous is not None and not previous.startswith('# Drevanta managed'):
        raise ValueError('Existing unmanaged proxy configuration was left unchanged.')
    inventory = run(['/usr/sbin/nginx', '-T'], 20)
    current_file = None
    for line in inventory.splitlines():
        if line.startswith('# configuration file '):
            current_file = line[len('# configuration file '):].rstrip(':')
        if current_file != str(path) and re.search(r'\bserver_name\b', line):
            values = line.split('server_name', 1)[1].split(';', 1)[0].split()
            if data['hostname'] in values:
                raise ValueError('This hostname belongs to an existing Nginx site. Review its configuration before connecting it.')
    if data.get('certificate'):
        custom = CUSTOM_CERTIFICATES / data['hostname']
        custom.mkdir(parents=True, exist_ok=True)
        os.chmod(custom, 0o700)
        atomic(custom / 'fullchain.pem', data['certificate'] + (data['chain'] if data.get('chain') else ''))
        atomic(custom / 'privkey.pem', data['privateKey'])
        os.chmod(custom / 'privkey.pem', 0o600)
        run(['/usr/bin/openssl', 'x509', '-in', str(custom / 'fullchain.pem'), '-noout'], 20)
        run(['/usr/bin/openssl', 'pkey', '-in', str(custom / 'privkey.pem'), '-noout'], 20)
        data['certificatePath'] = str(custom)
    certificate = pathlib.Path(data['certificatePath']) if data.get('certificatePath') else CERTIFICATES / data['hostname'] / 'fullchain.pem'
    try:
        if not certificate.exists() and not data.get('certificatePath'):
            challenge = path.with_name(path.stem + '-challenge.conf')
            if previous and re.search(r'\bserver_name\s+' + re.escape(data['hostname']) + r'[;\s]', previous):
                raise ValueError('The previous route has no usable certificate. Repair it before publishing a replacement.')
            atomic(challenge, configuration(data))
            try:
                reload_nginx()
                from console_tls import certbot
                certbot(['certonly', '--webroot', '--webroot-path', str(ACME), '--non-interactive', '--agree-tos', '--register-unsafely-without-email', '--no-directory-hooks', '--domain', data['hostname']])
            finally:
                challenge.unlink(missing_ok=True)
                reload_nginx()
        if not data.get('certificatePath'):
            run(['/usr/bin/openssl', 'x509', '-in', str(certificate), '-noout', '-checkend', '3600'], 20)
        atomic(path, configuration(data, tls=True))
        reload_nginx()
        # systemctl reload is asynchronous: the first worker generation can still
        # serve the previous certificate for a moment. Verify with short retries
        # instead of racing the reload and rolling back a correct route.
        response = None
        for attempt in range(10):
            try:
                response = urllib.request.build_opener(NoRedirect).open('https://' + data['hostname'] + data['healthPath'], timeout=15)
            except urllib.error.HTTPError as error:
                response = error
                break
            except Exception as verify_error:
                if attempt == 9:
                    raise
                time.sleep(0.3)
        with response:
            if not 200 <= response.status < 400 or response.headers.get('X-Drevanta-Application') != data['applicationId']:
                raise RuntimeError('The public HTTPS serving path did not verify this application. Check DNS and the health path.')
        atomic(metadata / (data['applicationId'] + '-' + suffix + '.json'), json.dumps({key: value for key, value in data.items() if key not in ('certificate', 'privateKey', 'chain')}))
        expiry = run(['/usr/bin/openssl', 'x509', '-in', str(certificate), '-noout', '-enddate'], 20).strip()
        expires = None
        if expiry.startswith('notAfter='):
            expires = datetime.datetime.strptime(expiry[9:], '%b %d %H:%M:%S %Y %Z').replace(tzinfo=datetime.timezone.utc).isoformat()
        return {'ok': True, 'url': 'https://' + data['hostname'], 'tls': True, 'certificateExpiresAt': expires}
    except Exception as original:
        try:
            if previous is None:
                path.unlink(missing_ok=True)
            else:
                atomic(path, previous)
            reload_nginx()
        except Exception as recovery:
            raise RecoveryRequired('Proxy recovery needs administrator attention: ' + str(recovery)) from original
        raise original

def remove_route(data, config):
    if not isinstance(data, dict) or set(data) != {'action', 'applicationId', 'hostname'} or data['action'] != 'proxy.remove':
        raise ValueError('Unsupported route removal.')
    validate_request({**data, 'action': 'proxy.publish', 'port': 1024, 'healthPath': '/'}, config)
    suffix = hashlib.sha256(data['hostname'].encode()).hexdigest()[:16]
    paths = [NGINX / ('drevanta-' + data['applicationId'] + ending + '.conf') for ending in ['', '-' + suffix]]
    saved = {}
    for path in paths:
        if path.is_symlink():
            raise ValueError('A route configuration cannot be a symbolic link.')
        if path.exists() and re.search(r'\bserver_name\s+' + re.escape(data['hostname']) + r'[;\s]', path.read_text()):
            content = path.read_text()
            if not content.startswith('# Drevanta managed application ' + data['applicationId']):
                raise ValueError('An unmanaged route was preserved.')
            saved[path] = content
    try:
        for path in saved:
            path.unlink()
        reload_nginx()
    except Exception:
        for path, content in saved.items():
            atomic(path, content)
        reload_nginx()
        raise
    for path in (ROOT / 'routes').glob('*.json'):
        record = json.loads(path.read_text())
        if record.get('applicationId') == data['applicationId'] and record.get('hostname') == data['hostname']:
            path.unlink()
    return {'ok': True, 'removed': True, 'hostname': data['hostname']}

def reassign_route(data, config):
    if not isinstance(data, dict) or data.get('action') != 'proxy.reassign' or 'previousApplicationId' not in data:
        raise ValueError('Unsupported route reassignment.')
    previous_id = data['previousApplicationId']
    if not isinstance(previous_id, str) or not re.fullmatch(r'application_[a-f0-9-]{36}', previous_id):
        raise ValueError('Invalid previous application owner.')
    publish_data = {key: value for key, value in data.items() if key != 'previousApplicationId'}
    publish_data['action'] = 'proxy.publish'
    validate_request(publish_data, config)
    suffix = hashlib.sha256(data['hostname'].encode()).hexdigest()[:16]
    saved = {}
    for ending in ['', '-' + suffix]:
        path = NGINX / ('drevanta-' + previous_id + ending + '.conf')
        if path.is_symlink():
            raise ValueError('A route configuration cannot be a symbolic link.')
        if path.exists() and re.search(r'\bserver_name\s+' + re.escape(data['hostname']) + r'[;\s]', path.read_text()):
            if not path.read_text().startswith('# Drevanta managed application ' + previous_id):
                raise ValueError('An unmanaged route was preserved.')
            saved[path] = path.read_text()
    records = {}
    for path in (ROOT / 'routes').glob('*.json'):
        record = json.loads(path.read_text())
        if record.get('applicationId') == previous_id and record.get('hostname') == data['hostname']:
            records[path] = path.read_text()
    try:
        remove_route({'action': 'proxy.remove', 'applicationId': previous_id, 'hostname': data['hostname']}, config)
        return publish(publish_data, config)
    except Exception as error:
        try:
            for path, content in {**saved, **records}.items():
                atomic(path, content)
            reload_nginx()
        except Exception as recovery:
            raise RecoveryRequired('Domain reassignment needs recovery: ' + str(recovery)) from error
        raise


def health():
    import shutil
    result = {}
    nginx = subprocess.run(['/usr/sbin/nginx', '-t'], capture_output=True, text=True, timeout=20)
    result['nginx'] = 'ok' if nginx.returncode == 0 else ('error: ' + nginx.stderr.strip()[-200:])
    docker = subprocess.run(['/usr/bin/docker', 'version', '--format', '{{.Server.Version}}'], capture_output=True, text=True, timeout=20)
    result['docker'] = docker.stdout.strip() or 'unavailable'
    usage = shutil.disk_usage('/')
    result['disk'] = {'totalBytes': usage.total, 'availableBytes': usage.free}
    meminfo = {}
    for line in pathlib.Path('/proc/meminfo').read_text().splitlines():
        key, value = line.split(':', 1)
        if key in ('MemTotal', 'MemAvailable'):
            meminfo[key] = int(value.strip().split()[0]) * 1024
    result['memory'] = {'totalBytes': meminfo.get('MemTotal'), 'availableBytes': meminfo.get('MemAvailable')}
    result['uptimeSeconds'] = int(float(pathlib.Path('/proc/uptime').read_text().split()[0]))
    ufw = pathlib.Path('/usr/sbin/ufw')
    if ufw.exists():
        status = subprocess.run(['/usr/sbin/ufw', 'status'], capture_output=True, text=True, timeout=20)
        lines = status.stdout.strip().splitlines()
        result['firewall'] = {'present': True, 'state': 'active' if 'Status: active' in status.stdout else 'inactive', 'rules': max(0, len(lines) - 4)}
    else:
        result['firewall'] = {'present': False, 'state': 'not installed'}
    parsed = {}
    for unit in ('drevanta-backup.timer', 'drevanta-renew.timer'):
        show = subprocess.run(['/bin/systemctl', 'show', unit, '-p', 'LastTriggerUSec', '-p', 'NextElapseUSec', '-p', 'ActiveState', '--no-pager'], capture_output=True, text=True, timeout=20)
        parsed[unit] = {}
        for line in show.stdout.splitlines():
            field, _, value = line.partition('=')
            parsed[unit][field.replace('USec', '')] = value.strip()
    result['timers'] = parsed
    return result

class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            credentials = self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i'))
            _, uid, _ = struct.unpack('3i', credentials)
            config = json.loads(CONFIG.read_text())
            if uid not in [0, pwd.getpwnam(config.get('controlUser', 'drevanta')).pw_uid]:
                raise PermissionError('The local caller is not authorized.')
            raw = self.rfile.readline(32769)
            if len(raw) > 32768 or not raw.endswith(b'\n'):
                raise ValueError('Invalid host operation envelope.')
            data = json.loads(raw)
            if isinstance(data, dict) and data.get('action') == 'console.domain':
                if set(data) != {'action', 'hostname'}: raise ValueError('Unsupported console operation.')
                from console_tls import configure
                result = configure(data['hostname'])
            elif isinstance(data, dict) and data.get('action') == 'ssh.reconcile':
                from ssh_host import reconcile
                result = reconcile(data, config)
            elif isinstance(data, dict) and data.get('action') == 'proxy.remove':
                result = remove_route(data, config)
            elif isinstance(data, dict) and data.get('action') == 'proxy.reassign':
                result = reassign_route(data, config)
            elif isinstance(data, dict) and data.get('action') == 'health':
                if set(data) != {'action'}: raise ValueError('Unsupported health operation.')
                result = {'ok': True, **health()}
            else: result = publish(data, config)
        except Exception as error:
            result = {'ok': False, 'error': str(error)[:2400], 'recoveryRequired': isinstance(error, RecoveryRequired) or getattr(error, 'recovery_required', False)}
        self.wfile.write(json.dumps(result).encode() + b'\n')

def prepare_socket_directory(account):
    SOCKET.parent.mkdir(mode=0o750, parents=True, exist_ok=True)
    os.chown(SOCKET.parent, 0, account.pw_gid)
    os.chmod(SOCKET.parent, 0o750)

if __name__ == '__main__':
    os.umask(0o077)
    account = pwd.getpwnam('drevanta')
    prepare_socket_directory(account)
    if SOCKET.exists():
        if not SOCKET.is_socket():
            raise RuntimeError('The host-agent socket path is occupied.')
        SOCKET.unlink()
    with socketserver.UnixStreamServer(str(SOCKET), Handler) as server:
        os.chown(SOCKET, 0, account.pw_gid)
        os.chmod(SOCKET, 0o660)
        server.serve_forever()

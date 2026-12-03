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

def validate_request(data, config):
    if not isinstance(data, dict) or set(data) != {'action', 'applicationId', 'hostname', 'port', 'healthPath'} or data['action'] != 'proxy.publish':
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
    return data

def configuration(data, tls=False):
    hostname, port = data['hostname'], data['port']
    challenge = f'location ^~ /.well-known/acme-challenge/ {{ root {ACME}; }}'
    if not tls:
        return f'# Drevanta managed ACME challenge\nserver {{ listen 80; server_name {hostname}; {challenge} location / {{ return 503; }} }}\n'
    certificate = CERTIFICATES / hostname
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
        proxy_pass http://127.0.0.1:{port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $drevanta_upgrade;
        proxy_read_timeout 180s;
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
    path = NGINX / ('drevanta-' + data['applicationId'] + '.conf')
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
    certificate = CERTIFICATES / data['hostname'] / 'fullchain.pem'
    try:
        if not certificate.exists():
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
        run(['/usr/bin/openssl', 'x509', '-in', str(certificate), '-noout', '-checkend', '3600'], 20)
        atomic(path, configuration(data, tls=True))
        reload_nginx()
        try:
            response = urllib.request.build_opener(NoRedirect).open('https://' + data['hostname'] + data['healthPath'], timeout=15)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            if not 200 <= response.status < 400 or response.headers.get('X-Drevanta-Application') != data['applicationId']:
                raise RuntimeError('The public HTTPS serving path did not verify this application. Check DNS and the health path.')
        atomic(metadata / (data['applicationId'] + '.json'), json.dumps(data))
        return {'ok': True, 'url': 'https://' + data['hostname'], 'tls': True}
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

class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            credentials = self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i'))
            _, uid, _ = struct.unpack('3i', credentials)
            config = json.loads(CONFIG.read_text())
            if uid not in [0, pwd.getpwnam(config.get('controlUser', 'drevanta')).pw_uid]:
                raise PermissionError('The local caller is not authorized.')
            raw = self.rfile.readline(8193)
            if len(raw) > 8192 or not raw.endswith(b'\n'):
                raise ValueError('Invalid host operation envelope.')
            data = json.loads(raw)
            if isinstance(data, dict) and data.get('action') == 'console.domain':
                if set(data) != {'action', 'hostname'}: raise ValueError('Unsupported console operation.')
                from console_tls import configure
                result = configure(data['hostname'])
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

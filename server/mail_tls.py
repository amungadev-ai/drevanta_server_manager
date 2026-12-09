"""Owned mail-host certificate only; no arbitrary paths, ports or proxy destinations."""
import datetime
import hashlib
import json
import pathlib
import re
import time
import urllib.request


def configure(data, config):
    from console_tls import ACME, CERTIFICATES, ROOT, NGINX, CONFIG, assert_available, atomic, certbot, reload_nginx, run
    if not isinstance(data, dict) or set(data) != {'action', 'hostname'} or data['action'] != 'mail.certificate':
        raise ValueError('Unsupported mail certificate operation.')
    hostname = data['hostname']
    if not isinstance(hostname, str) or len(hostname) > 253 or not re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}', hostname):
        raise ValueError('Use a valid dedicated mail hostname.')
    if hostname in config.get('reservedHostnames', []) and config.get('mailHostname') != hostname:
        raise ValueError('The console hostname cannot also be the managed mail hostname.')
    ROOT.mkdir(mode=0o755, parents=True, exist_ok=True)
    ACME.mkdir(mode=0o755, parents=True, exist_ok=True)
    ROOT.chmod(0o755)
    ACME.chmod(0o755)
    metadata = ROOT / 'mail.json'
    if metadata.exists() and json.loads(metadata.read_text())['hostname'] != hostname:
        raise ValueError('The existing mail hostname must be migrated before changing it.')
    suffix = hashlib.sha256(hostname.encode()).hexdigest()[:16]
    path = NGINX / ('drevanta-mail-' + suffix + '.conf')
    if path.is_symlink(): raise ValueError('The managed mail configuration cannot be a symbolic link.')
    previous = path.read_text() if path.exists() else None
    if previous and not previous.startswith('# Drevanta managed mail certificate'):
        raise ValueError('An unmanaged configuration occupies the mail hostname.')
    assert_available(hostname, path)
    name = 'drevanta-mail-' + hostname
    certificate, key = CERTIFICATES / name / 'fullchain.pem', CERTIFICATES / name / 'privkey.pem'
    challenge = f'location ^~ /.well-known/acme-challenge/ {{ root {ACME}; }}'
    http = f'# Drevanta managed mail certificate\nserver {{ listen 80; server_name {hostname}; {challenge} location / {{ return 308 https://{hostname}$request_uri; }} }}\n'
    try:
        atomic(path, http)
        reload_nginx()
        if not certificate.exists():
            certbot(['certonly', '--webroot', '--webroot-path', str(ACME), '--cert-name', name, '--domain', hostname, '--non-interactive', '--agree-tos', '--register-unsafely-without-email', '--no-directory-hooks'])
        run(['/usr/bin/openssl', 'x509', '-in', str(certificate), '-noout', '-checkhost', hostname], 20)
        try:
            run(['/usr/bin/openssl', 'x509', '-in', str(certificate), '-noout', '-checkend', '3600'], 20)
        except RuntimeError:
            certbot(['renew', '--cert-name', name, '--non-interactive', '--no-directory-hooks'])
            run(['/usr/bin/openssl', 'x509', '-in', str(certificate), '-noout', '-checkend', '3600'], 20)
        tls = f'''server {{
 listen 443 ssl;
 server_name {hostname};
 ssl_certificate {certificate};
 ssl_certificate_key {key};
 ssl_protocols TLSv1.2 TLSv1.3;
 location = /mail-healthz {{ add_header X-Drevanta-Mail "{hostname}" always; return 200 "Drevanta mail host\\n"; }}
 location / {{ return 404; }}
}}
'''
        atomic(path, http + tls)
        reload_nginx()
        problem = None
        for _ in range(5):
            try:
                with urllib.request.urlopen('https://' + hostname + '/mail-healthz', timeout=15) as response:
                    if response.status == 200 and response.headers.get('X-Drevanta-Mail') == hostname:
                        problem = None
                        break
                    problem = RuntimeError('The public mail hostname did not verify. Check its DNS and HTTPS reachability.')
            except Exception as error:
                # A graceful nginx reload lets previous workers accept handshakes for a moment; retry until the new route serves.
                problem = error
            time.sleep(2)
        if problem is not None:
            raise problem
        expiry = run(['/usr/bin/openssl', 'x509', '-in', str(certificate), '-noout', '-enddate'], 20)
        expires = datetime.datetime.strptime(expiry.removeprefix('notAfter='), '%b %d %H:%M:%S %Y %Z').replace(tzinfo=datetime.timezone.utc).isoformat()
        atomic(metadata, json.dumps({'hostname': hostname, 'certificateName': name}))
        config['mailHostname'] = hostname
        config['reservedHostnames'] = sorted(set(config.get('reservedHostnames', []) + [hostname]))
        atomic(CONFIG, json.dumps(config))
        return {'ok': True, 'hostname': hostname, 'certificatePath': str(certificate), 'keyPath': str(key), 'certificateExpiresAt': expires, 'tls': True}
    except Exception:
        if previous is None: path.unlink(missing_ok=True)
        else: atomic(path, previous)
        reload_nginx()
        raise

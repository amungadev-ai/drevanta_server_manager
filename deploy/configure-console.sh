#!/usr/bin/env bash
# Add or repair the optional HTTPS console route after installation.
set -euo pipefail
umask 077
domain="${1:-}"
[[ "$(id -u)" == 0 && -f /etc/drevanta/server.env ]] || { printf 'Run as root after installing Drevanta.\n' >&2; exit 1; }
[[ "$domain" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$ && "$domain" != *..* ]] || { printf 'Enter the optional console DNS hostname.\n' >&2; exit 1; }
target=/etc/nginx/sites-available/drevanta-control
if [[ -e "$target" ]] && ! head -n 1 "$target" | grep -Fxq '# Drevanta managed control-plane proxy.'; then printf 'Existing unmanaged console configuration was left unchanged.\n' >&2; exit 1; fi
export DREVANTA_INSTALL_DOMAIN="$domain"
python3 - <<'PY'
import os,subprocess
domain=os.environ['DREVANTA_INSTALL_DOMAIN'];current=None
inventory=subprocess.run(['/usr/sbin/nginx','-T'],check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True).stdout
for line in inventory.splitlines():
    if line.startswith('# configuration file '): current=line[len('# configuration file '):].rstrip(':')
    if current not in ['/etc/nginx/sites-enabled/drevanta-control','/etc/nginx/sites-available/drevanta-control'] and 'server_name ' in line and domain in line.split('server_name',1)[1].split(';',1)[0].split(): raise SystemExit('This hostname belongs to another Nginx site. Review it before connecting Drevanta.')
PY
install -d -m 0755 /var/lib/drevanta-agent /var/lib/drevanta-agent/acme
certificate="/etc/letsencrypt/live/$domain/fullchain.pem"
if [[ ! -f "$certificate" ]]; then
  cat > "$target" <<NGINX
# Drevanta managed control-plane proxy.
server {
    listen 80;
    server_name $domain;
    location ^~ /.well-known/acme-challenge/ { root /var/lib/drevanta-agent/acme; }
    location / { return 503; }
}
NGINX
  [[ -e /etc/nginx/sites-enabled/drevanta-control ]] || ln -s "$target" /etc/nginx/sites-enabled/drevanta-control
  nginx -t
  systemctl reload nginx
  certbot certonly --webroot --webroot-path /var/lib/drevanta-agent/acme --non-interactive --agree-tos --register-unsafely-without-email -d "$domain"
fi
openssl x509 -in "$certificate" -noout -checkend 3600
cat > "$target" <<NGINX
# Drevanta managed control-plane proxy.
server {
    listen 80;
    server_name $domain;
    location ^~ /.well-known/acme-challenge/ { root /var/lib/drevanta-agent/acme; }
    location / { return 308 https://\$host\$request_uri; }
}
server {
    listen 443 ssl;
    server_name $domain;
    ssl_certificate /etc/letsencrypt/live/$domain/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$domain/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 50m;
    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 180s;
    }
}
NGINX
[[ -e /etc/nginx/sites-enabled/drevanta-control ]] || ln -s "$target" /etc/nginx/sites-enabled/drevanta-control
nginx -t
systemctl reload nginx
python3 - <<'PY'
import json,os,pathlib,urllib.request
domain=os.environ['DREVANTA_INSTALL_DOMAIN']
with urllib.request.urlopen('https://'+domain+'/healthz',timeout=15) as response:
    assert json.load(response).get('service')=='drevanta-control-plane','Public HTTPS did not reach the Drevanta API.'
p=pathlib.Path('/etc/drevanta/server.env');lines=p.read_text().splitlines();lines=[line for line in lines if not line.startswith('DREVANTA_PUBLIC_URL=')];lines.append('DREVANTA_PUBLIC_URL='+json.dumps('https://'+domain));p.write_text('\n'.join(lines)+'\n');p.chmod(0o600)
p=pathlib.Path('/etc/drevanta/agent.json');config=json.loads(p.read_text());config['reservedHostnames']=list(set(config.get('reservedHostnames',[])+[domain]));p.write_text(json.dumps(config));p.chmod(0o600)
PY
systemctl restart drevanta
printf 'Verified console HTTPS: https://%s\n' "$domain"

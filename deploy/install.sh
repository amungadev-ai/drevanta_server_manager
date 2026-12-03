#!/usr/bin/env bash
# Run a reviewed, commit-pinned copy from your own SSH session.
set -euo pipefail
umask 077
repository='https://github.com/amungadev-ai/drevanta_server_manager.git'
install_root='/opt/drevanta'
commit=''
domain=''
with_scanner=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --commit) commit="$2"; shift 2 ;;
    --domain) domain="$2"; shift 2 ;;
    --with-scanner) with_scanner=1; shift ;;
    --check) exec bash "$(dirname "$0")/preflight.sh" ;;
    *) printf 'Usage: install.sh --commit FULL_SHA [--domain panel.example.com] [--with-scanner]\n' >&2; exit 1 ;;
  esac
done
[[ "$(id -u)" == 0 ]] || { printf 'Run this installer as the VPS administrator.\n' >&2; exit 1; }
[[ "$commit" =~ ^[a-f0-9]{40}$ ]] || { printf 'Choose a reviewed full commit SHA with --commit.\n' >&2; exit 1; }
[[ ! -e "$install_root" && ! -e /etc/drevanta/server.env ]] || { printf 'An installation already exists. It has been left unchanged. Review the upgrade runbook.\n' >&2; exit 1; }
for managed_path in /etc/drevanta/agent.json /etc/nginx/conf.d/drevanta-upgrade.conf /etc/systemd/system/drevanta.service /etc/systemd/system/drevanta-agent.service; do
  [[ ! -e "$managed_path" ]] || { printf 'Existing configuration left unchanged: %s\n' "$managed_path" >&2; exit 1; }
done
if [[ -n "$domain" ]]; then
  [[ "$domain" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$ && "$domain" != *..* ]] || { printf 'Enter a DNS hostname without a scheme or path.\n' >&2; exit 1; }
  if [[ -e /etc/nginx/sites-available/drevanta-control ]]; then printf 'Existing Drevanta proxy configuration was left unchanged.\n' >&2; exit 1; fi
fi
printf 'Installing the single-VPS control plane from commit %s.\n' "$commit"
printf 'Existing application, database and SSH configurations will be preserved.\n'
apt-get update
apt-get install -y ca-certificates git nodejs npm python3
node -e 'if(Number(process.versions.node.split(".")[0])<24){console.error("Node.js 24 or newer is required. Install that runtime before continuing.");process.exit(1)};require("node:sqlite")'
if ! command -v docker >/dev/null 2>&1; then apt-get install -y docker.io; fi
systemctl enable --now docker
if ! id drevanta >/dev/null 2>&1; then useradd --system --create-home --home-dir /var/lib/drevanta --shell /usr/sbin/nologin drevanta; fi
usermod -aG docker drevanta
mkdir -p /etc/drevanta /var/lib/drevanta
chmod 700 /etc/drevanta /var/lib/drevanta
chown drevanta:drevanta /var/lib/drevanta
git clone --no-checkout "$repository" "$install_root"
git -C "$install_root" checkout --detach "$commit"
chown -R drevanta:drevanta "$install_root"
cd "$install_root"
runuser -u drevanta -- npm ci
runuser -u drevanta -- npm run control:test
runuser -u drevanta -- npm run build
apt-get install -y nginx certbot python3-certbot-nginx sudo openssl
install -d -m 0755 /usr/local/libexec/drevanta
install -m 0644 server/host-agent.py /usr/local/libexec/drevanta/host-agent.py
export DREVANTA_INSTALL_DOMAIN="$domain"
python3 - <<'PY'
import os,json,pathlib
p=pathlib.Path('/etc/drevanta/agent.json');p.write_text(json.dumps({'controlUser':'drevanta','reservedHostnames':[os.environ['DREVANTA_INSTALL_DOMAIN']]if os.environ['DREVANTA_INSTALL_DOMAIN']else []}));p.chmod(0o600)
PY
cat > /etc/nginx/conf.d/drevanta-upgrade.conf <<'NGINX'
# Drevanta application WebSocket upgrade mapping.
map $http_upgrade $drevanta_upgrade { default upgrade; '' close; }
NGINX
install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/drevanta-nginx <<'HOOK'
#!/usr/bin/env bash
set -e
/usr/sbin/nginx -t
/usr/bin/systemctl reload nginx
HOOK
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/drevanta-nginx
cat > /etc/systemd/system/drevanta-agent.service <<'AGENT'
[Unit]
Description=Drevanta restricted local reverse-proxy agent
After=nginx.service
[Service]
ExecStart=/usr/bin/python3 /usr/local/libexec/drevanta/host-agent.py
Restart=on-failure
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
AGENT
if [[ "$with_scanner" == 1 ]]; then
  apt-get install -y clamav-daemon clamav-freshclam
  usermod -aG clamav drevanta
  systemctl enable --now clamav-freshclam clamav-daemon
fi
read -r -p 'Panel username [admin]: ' owner_name </dev/tty
owner_name="${owner_name:-admin}"
while true; do
  read -r -s -p 'New panel password (14+ characters): ' owner_password </dev/tty; printf '\n'
  read -r -s -p 'Confirm panel password: ' confirmation </dev/tty; printf '\n'
  [[ ${#owner_password} -ge 14 && ${#owner_password} -le 200 && "$owner_password" == "$confirmation" ]] && break
  printf 'The passwords must match and contain 14–200 characters.\n'
done
export DREVANTA_INSTALL_USERNAME="$owner_name" DREVANTA_INSTALL_PASSWORD="$owner_password" DREVANTA_INSTALL_DOMAIN="$domain" DREVANTA_INSTALL_SCANNER="$with_scanner"
python3 - <<'PY'
import os,json,pathlib
domain=os.environ['DREVANTA_INSTALL_DOMAIN']
values={'DREVANTA_OWNER_USERNAME':os.environ['DREVANTA_INSTALL_USERNAME'],'DREVANTA_OWNER_PASSWORD':os.environ['DREVANTA_INSTALL_PASSWORD'],'DREVANTA_DATA':'/var/lib/drevanta/control-plane','DREVANTA_STATIC':'/opt/drevanta/out','DREVANTA_ENABLE_HOST':'1','DREVANTA_PROXY_SOCKET':'/run/drevanta-agent/control.sock','HOST':'127.0.0.1','PORT':'8787','DREVANTA_PUBLIC_URL':('https://'+domain)if domain else '', 'DREVANTA_SCANNER':'clamdscan'if os.environ['DREVANTA_INSTALL_SCANNER']=='1'else ''}
p=pathlib.Path('/etc/drevanta/server.env');p.write_text('\n'.join(k+'='+json.dumps(v,ensure_ascii=False)for k,v in values.items())+'\n');p.chmod(0o600)
PY
unset owner_password confirmation DREVANTA_INSTALL_PASSWORD
cat > /etc/systemd/system/drevanta.service <<'UNIT'
[Unit]
Description=Drevanta single-VPS control plane and worker
After=network-online.target docker.service
Wants=network-online.target
[Service]
Type=simple
User=drevanta
Group=drevanta
SupplementaryGroups=docker
WorkingDirectory=/opt/drevanta
EnvironmentFile=/etc/drevanta/server.env
ExecStart=/usr/bin/node /opt/drevanta/server/main.mjs
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/drevanta
MemoryMax=1G
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now nginx drevanta-agent drevanta
ready=0
for attempt in $(seq 1 30); do
  if python3 -c 'import urllib.request;urllib.request.urlopen("http://127.0.0.1:8787/healthz",timeout=2)' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[[ "$ready" == 1 ]] || { printf 'The service did not become healthy. Inspect: journalctl -u drevanta. Bootstrap configuration was retained for recovery.\n' >&2; exit 1; }
sed -i '/^DREVANTA_OWNER_PASSWORD=/d' /etc/drevanta/server.env
if [[ -n "$domain" ]]; then
  bash deploy/configure-console.sh "$domain"
else
  printf 'Control plane installed on loopback. From your computer, open an SSH tunnel:\n'
  printf 'ssh -L 8787:127.0.0.1:8787 YOUR_SSH_ACCOUNT@YOUR_SERVER_ADDRESS\n'
  printf 'Then open http://127.0.0.1:8787. A custom hostname is optional.\n'
fi
printf 'Sign in with the panel account you created. GitHub App registration and AI provider keys are in Settings → Integrations.\n'
printf 'Keep /var/lib/drevanta/control-plane/master.key with encrypted metadata backups. Losing it makes protected provider and application secrets unrecoverable.\n'

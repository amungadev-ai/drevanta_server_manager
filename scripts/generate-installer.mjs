import { readFile, writeFile } from 'node:fs/promises';
const python = await readFile('deploy/release_payload.py', 'utf8');
const shell = [
  '#!/usr/bin/env bash', '# Drevanta packaged installer; generated from deploy/release_payload.py.',
  'set -euo pipefail', 'umask 077',
  'if [[ "$(id -u)" != 0 ]]; then printf "Run this in your root SSH session.\\n" >&2; exit 1; fi',
  'if [[ ! -r /etc/os-release ]]; then printf "Ubuntu or Debian Linux is required.\\n" >&2; exit 1; fi',
  '. /etc/os-release',
  'case "$ID" in ubuntu|debian) ;; *) printf "This release supports Ubuntu and Debian.\\n" >&2; exit 1 ;; esac',
  'if [[ "$ID" == ubuntu && "${VERSION_ID%%.*}" -lt 22 ]] || [[ "$ID" == debian && "${VERSION_ID%%.*}" -lt 12 ]]; then printf "Use Ubuntu 22.04+ or Debian 12+.\\n" >&2; exit 1; fi',
  'install -d -m 0755 /var/log', 'touch /var/log/drevanta-install.log', 'chmod 0600 /var/log/drevanta-install.log',
  'printf "Drevanta installation — preparing essential tools…\\n"',
  'if ! command -v python3 >/dev/null 2>&1 || [[ ! -s /etc/ssl/certs/ca-certificates.crt ]]; then',
  ' if ! (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends python3 ca-certificates) >>/var/log/drevanta-install.log 2>&1; then',
  '  printf "Preparation paused. Details: /var/log/drevanta-install.log\\n" >&2; exit 1', ' fi', 'fi',
  "python3 - \"$@\" <<'DREVANTA_PYTHON'", python, 'DREVANTA_PYTHON', ''
];
await writeFile('install.sh', shell.join('\n'), { mode: 0o755 }); console.log('Generated the one-command release installer.');

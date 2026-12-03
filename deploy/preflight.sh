#!/usr/bin/env bash
set -euo pipefail
printf 'Drevanta read-only VPS preflight\n'
uname -sr
if [[ -r /etc/os-release ]]; then cat /etc/os-release; fi
for program in node npm docker nginx mysql psql clamdscan git; do
  if command -v "$program" >/dev/null 2>&1; then printf '%s: %s\n' "$program" "$(command -v "$program")"; else printf '%s: not installed\n' "$program"; fi
done
if command -v node >/dev/null 2>&1; then node --version; fi
df -h /
free -m
ss -ltn
if command -v systemctl >/dev/null 2>&1; then systemctl --no-pager --type=service --state=running; fi

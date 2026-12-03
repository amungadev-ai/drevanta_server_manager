#!/usr/bin/env bash
# Source-checkout compatibility entry. The public installer is /install.sh.
set -euo pipefail
exec bash "$(dirname "$0")/../install.sh" "$@"

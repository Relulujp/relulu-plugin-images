#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node "$repo_root/scripts/cloud-verify.mjs"
echo "[relulu-plugin-images] cloud-verify: PASS"

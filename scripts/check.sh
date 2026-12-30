#!/usr/bin/env bash
# Repository checks: catalog <-> files, links, no placeholder text, no emoji. Prints OK on success.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
echo "check: ${ROOT}"
bun test "${ROOT}/telegram/"
node --test "${ROOT}/carousel/generate.test.mjs"
python3 "${ROOT}/scripts/check.py"

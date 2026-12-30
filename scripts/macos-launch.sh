#!/usr/bin/env bash
set -euo pipefail

# Safe macOS launcher for Antigravity Desktop with local CDP enabled.
# Does not modify the code-signed Antigravity.app bundle.
open -a "Antigravity" --args --remote-debugging-port=0 "$@"

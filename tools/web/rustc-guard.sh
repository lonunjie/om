#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Cargo's rustc-wrapper (.cargo/config.toml): refuses a wasm compile when a coding agent runs it on a local machine. It catches
# packages/om-core-wasm/build.mjs and a direct cargo build alike. CI and OM_LOCAL_BUILD=1 pass, as does the release reproducibility check
# (it sets OM_WASM_TARGET_DIR). The release build itself hands cargo a clean environment without agent variables. Same rule as local-build-guard.mjs.
if [ -n "${CLAUDECODE}${CODEX}${CODEX_SANDBOX}${CODEX_THREAD_ID}${CODEX_CI}" ] && [ -z "${CI}${OM_WASM_TARGET_DIR}" ] && [ "${OM_LOCAL_BUILD}" != 1 ]; then
  case " $* " in
    *" wasm32-unknown-unknown "*)
      cat >&2 <<'MSG'
Refused: a wasm build on a local machine. Build and test OM on GitHub (om/AGENTS.md).
Instead: commit, push your branch, then
  gh workflow run verify.yml --ref <branch>        (full checks; browser-tests.yml for the browser suite)
To get the built Core modules, download them from a browser-tests run:
  gh run list --workflow browser-tests.yml --limit 10
  gh run download <run-id> --name core-base --dir packages/om-core-wasm/dist
  gh run download <run-id> --name core-groups --dir packages/om-core-wasm/dist
Only if GitHub cannot be used: set OM_LOCAL_BUILD=1.
MSG
      exit 1 ;;
  esac
fi
exec "$@"

// SPDX-License-Identifier: AGPL-3.0-or-later
// Operator rule 2026-12-28: build and test OM on GitHub, not on a local machine. This makes it enforceable for coding agents: a full,
// unfiltered test run is refused when an agent's environment is present, unless CI is set or OM_LOCAL_BUILD=1 (wasm: rustc-guard.sh).
// People at a terminal are not affected.

const AGENT_VARS = ["CLAUDECODE", "CODEX", "CODEX_SANDBOX", "CODEX_THREAD_ID", "CODEX_CI"];

/** The refusal text for `what`, or null when it may run. */
export function localBuildRefusal(what, env = process.env) {
  if (!AGENT_VARS.some((name) => env[name]) || env.CI || env.OM_LOCAL_BUILD === "1") return null;
  return [
    `Refused: ${what} on a local machine. Build and test OM on GitHub (om/AGENTS.md).`,
    "Instead: commit, push your branch, then",
    "  gh workflow run verify.yml --ref <branch>        (full checks; browser-tests.yml for the browser suite)",
    "To get the built Core modules, download them from a browser-tests run:",
    "  gh run list --workflow browser-tests.yml --limit 10",
    "  gh run download <run-id> --name core-base --dir packages/om-core-wasm/dist",
    "  gh run download <run-id> --name core-groups --dir packages/om-core-wasm/dist",
    "Here, run only targeted tests (pnpm test <file or folder>) and pnpm typecheck.",
    "Only if GitHub cannot be used: set OM_LOCAL_BUILD=1.",
  ].join("\n");
}

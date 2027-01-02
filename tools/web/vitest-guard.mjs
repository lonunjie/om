// SPDX-License-Identifier: AGPL-3.0-or-later
// Vitest globalSetup: refuses a full, unfiltered run from a coding agent's environment (local-build-guard.mjs).
import { localBuildRefusal } from "./local-build-guard.mjs";

export function setup(project) {
  const vitest = project.vitest;
  // A run narrowed to files or to what changed is the targeted kind. A test-name filter alone still loads every file.
  if (vitest.filenamePattern?.length || vitest.config.changed || vitest.config.related?.length) return;
  const refusal = localBuildRefusal("a full test run");
  if (refusal !== null) throw new Error(refusal);
}

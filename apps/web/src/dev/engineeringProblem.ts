// SPDX-License-Identifier: MPL-2.0
// Dev and engineering builds only: why the engineering Core could not start. Kept apart from realPlugins so a page can say it
// without loading the scope host.
import type { Missing } from "./realPlugins";

export const engineeringProblem: Readonly<Record<Missing, string>> = {
  module_missing: "Build the engineering Core module first: pnpm --filter @om/core-wasm build:wasm:scope",
  module_mismatch: "The engineering Core module does not match the digest its build wrote. Build it again.",
  corpus_missing: "The plugin corpus is missing from verification/prototypes/plugins-wire.",
};

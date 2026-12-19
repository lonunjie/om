// SPDX-License-Identifier: MPL-2.0
// History import and export in release builds (ADR-0342): the archive engine over whichever release module started.
import type { WasmCore } from "@om/core-wasm";
import { createPortabilityEngine, type PortabilityEngine } from "../../../../packages/om-core-wasm/src/portability";

/** The archive engine over a release module, or undefined when the module does not answer its registry (a module built without it). */
export function releaseHistoryEngine(core: Pick<WasmCore, "call">): PortabilityEngine | undefined {
  const engine = createPortabilityEngine(core);
  try {
    const answer = engine.registry() as unknown;
    return typeof answer === "object" && answer !== null && "errorCodes" in answer ? engine : undefined;
  } catch {
    return undefined;
  }
}

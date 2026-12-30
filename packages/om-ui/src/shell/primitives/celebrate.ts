// SPDX-License-Identifier: MPL-2.0
// A short pop of OM's own rings and dots at a good moment (operator, 2026-12-30; ADR-UIUX-0028). Decoration only: it is hidden
// from screen readers, takes no pointer input, says nothing by itself, never delays a step, and stays still under Less motion
// or the Focus feel.
import { useEffect, useRef } from "react";

const PLAYFUL_BITS = 32;
const BITS = 20;
const LIFE_MS = 1600;

/** Whether this screen wants the pop at all. */
export function mayCelebrate(doc: Document = document): boolean {
  const root = doc.documentElement;
  if (root.dataset.feel === "focus" || root.dataset.motion === "reduced") return false;
  const win = doc.defaultView;
  return win === null || typeof win.matchMedia !== "function" || !win.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function celebrate(doc: Document = document): void {
  if (!mayCelebrate(doc) || doc.querySelector(".om-burst") !== null) return;
  const count = doc.documentElement.dataset.feel === "playful" ? PLAYFUL_BITS : BITS;
  const layer = doc.createElement("div");
  layer.className = "om-burst";
  layer.setAttribute("aria-hidden", "true");
  for (let i = 0; i < count; i += 1) {
    // A fixed fan, not random: every pop looks the same and tests see the same page.
    const angle = (i / count) * 2 * Math.PI + (i % 3) * 0.2;
    const reach = 7 + (i % 5) * 2.5;
    const bit = doc.createElement("span");
    bit.className = "om-burst__bit";
    bit.dataset.shape = i % 3 === 0 ? "ring" : "dot";
    bit.dataset.tone = String(i % 4);
    bit.style.setProperty("--om-burst-x", `${(Math.cos(angle) * reach).toFixed(2)}rem`);
    bit.style.setProperty("--om-burst-y", `${(Math.sin(angle) * reach).toFixed(2)}rem`);
    bit.style.setProperty("--om-burst-size", `${String(0.5 + (i % 4) * 0.2)}rem`);
    layer.appendChild(bit);
  }
  doc.body.appendChild(layer);
  setTimeout(() => { layer.remove(); }, LIFE_MS);
}

/**
 * Pops once when one new name joins the list: a friend who accepted, or an invite just accepted. The first list seen is the
 * starting point, and several arriving at once (a restore, a history import) are not a moment to celebrate.
 */
export function useCelebrateNew(owner: string, ids: readonly string[] | null): void {
  const seen = useRef<{ readonly owner: string; readonly ids: Set<string> } | null>(null);
  useEffect(() => {
    if (ids === null) return;
    const before = seen.current;
    if (before === null || before.owner !== owner) { seen.current = { owner, ids: new Set(ids) }; return; }
    const fresh = ids.filter((id) => !before.ids.has(id));
    for (const id of fresh) before.ids.add(id);
    if (fresh.length === 1) celebrate();
  }, [owner, ids]);
}

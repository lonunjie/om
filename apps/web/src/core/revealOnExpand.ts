// A press that opens something (a disclosure, "What is this", a code) brings what it opened into view: without this the
// new part can sit below the bottom edge and the press seems to have done nothing. It scrolls only as far as needed, so
// the pressed control stays in sight, and smoothly unless motion is reduced (the system setting or OM's own).
function still(view: Window, doc: Document): boolean {
  const own = doc.documentElement.dataset["motion"];
  if (own !== undefined) return own === "reduced";
  return typeof view.matchMedia === "function" && view.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function revealOnExpand(doc: Document = document): () => void {
  const onClick = (e: Event): void => {
    const target = e.target;
    const view = doc.defaultView;
    const control = target instanceof Element ? target.closest("summary, [aria-expanded]") : null;
    if (control === null || view === null) return;
    // Menus and sheets float above the page; only what opens in the flow needs a scroll.
    if (control.getAttribute("aria-haspopup") !== null) return;
    view.requestAnimationFrame(() => {
      let opened: Element | null = null;
      if (control.tagName === "SUMMARY") {
        const details = control.parentElement;
        if (details instanceof HTMLDetailsElement && details.open) opened = details;
      } else if (control.getAttribute("aria-expanded") === "true") {
        const id = control.getAttribute("aria-controls");
        opened = (id === null ? null : doc.getElementById(id)) ?? control.parentElement;
      }
      // jsdom has no scrollIntoView.
      if (opened !== null && typeof opened.scrollIntoView === "function") opened.scrollIntoView({ block: "nearest", behavior: still(view, doc) ? "auto" : "smooth" });
    });
  };
  doc.addEventListener("click", onClick);
  return () => { doc.removeEventListener("click", onClick); };
}

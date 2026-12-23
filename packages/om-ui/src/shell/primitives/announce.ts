// A screen reader listens for changes inside a live region it already knows. A `role="status"` line that is put on the page
// together with its text is often not read. This says those lines through a region that was there first, so no screen has
// to arrange that for itself. Lines that are already mounted and then change are read natively and are left alone.

/** Long enough for the new region to be known to the screen reader, and for focus to have moved onto the line if it will. */
export const ANNOUNCE_DELAY_MS = 150;
/** Then the region is emptied, so that reading through the page does not come across old words. */
export const ANNOUNCE_CLEAR_MS = 7000;

const STATUS = '[role="status"]';
/** Rendered empty by a modal surface: what is outside one may not be read, so it needs a region of its own. */
const SLOT = "[data-om-announcer]";

interface Region { readonly el: HTMLElement; queue: string[]; say: number | undefined; clear: number | undefined }

/** A closed shadow root: page queries (and tests) see the line once, not the line and its echo. */
function regionIn(host: Element): Region {
  const el = document.createElement("div");
  el.setAttribute("aria-live", "polite");
  el.setAttribute("aria-atomic", "true");
  // Properties, not a style attribute, which the content security policy would refuse.
  Object.assign(el.style, { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap" });
  host.attachShadow({ mode: "closed" }).append(el);
  return { el, queue: [], say: undefined, clear: undefined };
}

/** What a screen reader would read on the line: decoration hidden from it (a loader's playful line) stays out. */
const spoken = (line: Element): string => {
  const copy = line.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent.trim();
};

const unheard = (line: Element): boolean =>
  line.closest('[hidden], [inert], [aria-hidden="true"], details:not([open])') !== null || line.contains(document.activeElement);

export function announceMountedStatuses(root: HTMLElement = document.body): { readonly stop: () => void; readonly region: HTMLElement } {
  const host = document.createElement("div");
  root.append(host);
  const page = regionIn(host);
  const slots = new WeakMap<Element, Region>();
  const timers = new Set<number>();
  const after = (ms: number, run: () => void): number => {
    const id = window.setTimeout(() => { timers.delete(id); run(); }, ms);
    timers.add(id);
    return id;
  };
  const prepare = (slot: Element): void => { if (!slots.has(slot)) slots.set(slot, regionIn(slot)); };
  const regionFor = (line: Element): Region => {
    const slot = line.closest('[aria-modal="true"]')?.querySelector(SLOT);
    return (slot == null ? undefined : slots.get(slot)) ?? page;
  };
  const speak = (region: Region): void => {
    region.say = undefined;
    region.el.textContent = region.queue.join(" ");
    region.queue = [];
    if (region.clear !== undefined) window.clearTimeout(region.clear);
    region.clear = after(ANNOUNCE_CLEAR_MS, () => { region.el.textContent = ""; });
  };
  const hear = (line: Element): void => {
    after(ANNOUNCE_DELAY_MS, () => {
      const text = spoken(line);
      if (text === "" || !line.isConnected || unheard(line)) return;
      const region = regionFor(line);
      if (!region.queue.includes(text)) region.queue.push(text);
      if (region.say === undefined) { region.el.textContent = ""; region.say = after(ANNOUNCE_DELAY_MS, () => { speak(region); }); }
    });
  };
  const look = (node: Element): void => {
    if (node.matches(SLOT)) prepare(node);
    for (const slot of node.querySelectorAll(SLOT)) prepare(slot);
    // Only lines that arrive already worded; an empty one that is filled later announces itself.
    for (const line of [...(node.matches(STATUS) ? [node] : []), ...node.querySelectorAll(STATUS)]) {
      if (spoken(line) !== "") hear(line);
    }
  };
  const watch = new MutationObserver((changes) => {
    for (const change of changes) for (const node of change.addedNodes) if (node instanceof Element) look(node);
  });
  watch.observe(root, { childList: true, subtree: true });
  for (const slot of root.querySelectorAll(SLOT)) prepare(slot);
  return {
    region: page.el,
    stop: () => { watch.disconnect(); for (const id of timers) window.clearTimeout(id); host.remove(); },
  };
}

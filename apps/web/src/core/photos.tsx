// The optional profile photo in the web app (ADR-0357): this person's own photo, contacts' photos for every avatar, and
// the one gentle card that offers a guest a photo after their first message.
import { useCallback, useEffect, useRef, useState } from "react";
import { asConversationId, type ProfileId } from "@om/platform-api";
import { Button, firstOutcome, preparePhoto, resolveIntent, type ConversationServices, type PhotoSource, type PreparedPhoto } from "@om/ui";
import { appStrings as t } from "../copy/en";

/** This person's own photo as a data URL (`undefined` for none), and a way to change or remove it. */
export function useMyPhoto(services: ConversationServices): { readonly photo: string | undefined; readonly change: (p: PreparedPhoto | null) => Promise<boolean> } {
  const [photo, setPhoto] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    services.client.query({ kind: "GetPhoto", ctx: services.ctx }).then((url) => { if (live) setPhoto(url ?? undefined); }, () => undefined);
    return () => { live = false; };
  }, [services]);
  const change = useCallback(async (p: PreparedPhoto | null): Promise<boolean> => {
    const r = resolveIntent(services, "set-profile-photo", p === null ? {} : { mediaType: p.mediaType, data: p.data });
    if (r.status !== "intent") return false;
    try {
      const handle = await services.client.dispatch(r.intent);
      const outcome = await firstOutcome(services, handle.operationId);
      if (outcome.kind !== "Committed") return false;
      setPhoto(p?.url);
      return true;
    } catch {
      return false;
    }
  }, [services]);
  return { photo, change };
}

/** Contacts' photos, read from Core once per photo version (the summary's `photoTag`) and kept for this session. */
export function usePhotoCache(services: ConversationServices): PhotoSource {
  const [cache, setCache] = useState<ReadonlyMap<string, string | null>>(new Map());
  const asked = useRef(new Set<string>());
  useEffect(() => { asked.current.clear(); setCache(new Map()); }, [services]);
  return useCallback((id: string, tag: string | undefined) => {
    if (tag === undefined) return undefined;
    const key = `${id}:${tag}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit ?? undefined;
    if (!asked.current.has(key)) {
      asked.current.add(key);
      services.client.query({ kind: "GetPhoto", ctx: services.ctx, conversationId: asConversationId(id) })
        .then((url) => { setCache((m) => new Map(m).set(key, url)); }, () => undefined);
    }
    return undefined;
  }, [cache, services]);
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const sentKey = (p: ProfileId) => `om.photoCard.sent.${p}`;
const laterKey = (p: ProfileId) => `om.photoCard.later.${p}`;

// Two device-local marks (sent once, Not now at): kept in this browser's storage like other small display choices.
const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };
function read(key: string): string | null {
  try { return storage()?.getItem(key) ?? null; } catch { return null; }
}
function write(key: string, value: string): void {
  try { storage()?.setItem(key, value); } catch { /* private mode: the card may show again, which is harmless */ }
}

/**
 * Whether the guest photo card shows now: the person is a guest with no photo, has sent at least one message (remembered,
 * so the card does not vanish once the inviter answers), and did not tap Not now in the past week.
 */
export function photoCardDue(profile: ProfileId, opts: { readonly guest: boolean; readonly hasPhoto: boolean; readonly sentNow: boolean; readonly now: number }): boolean {
  if (!opts.guest || opts.hasPhoto) return false;
  if (opts.sentNow && read(sentKey(profile)) === null) write(sentKey(profile), "1");
  if (read(sentKey(profile)) === null) return false;
  const later = read(laterKey(profile));
  if (later === null) return true;
  const at = Number(later);
  return !(Number.isFinite(at) && opts.now < at + WEEK_MS);
}

export function snoozePhotoCard(profile: ProfileId, now: number): void { write(laterKey(profile), String(now)); }

/** "Add a photo so <inviter> knows it's you": a big Add photo and a small Not now, inside the chat. */
export function GuestPhotoCard({ inviter, onPick, onLater }: { readonly inviter: string | undefined; readonly onPick: (p: PreparedPhoto) => void; readonly onLater: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const c = t.photo;
  return (
    <section className="om-photo-card" aria-label={c.cardLabel}>
      <p className="om-photo-card__title">{c.card(inviter)}</p>
      <Button variant="primary" disabled={busy} onClick={() => input.current?.click()}>{c.cardAdd}</Button>
      <input
        ref={input} type="file" accept="image/*" hidden tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file === undefined) return;
          setBusy(true);
          void preparePhoto(file).then((r) => {
            setBusy(false);
            if (r === "not_a_picture") setProblem(c.picker.notAPicture);
            else if (r === "too_large") setProblem(c.picker.tooLarge);
            else onPick(r);
          });
        }}
      />
      {problem === null ? null : <p role="alert" className="om-photo-picker__problem">{problem}</p>}
      <button type="button" className="om-photo-card__later" onClick={onLater}>{c.cardLater}</button>
    </section>
  );
}

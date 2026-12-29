import { plainOf } from "./markup";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, TouchEvent } from "react";
import type { ConversationId, ConversationSummary } from "@om/platform-api";
import { shownName } from "./shownName";
import { usePressHeld } from "../shell/primitives/pressHeld";
import { Avatar, usePhotoSource } from "./Avatar";
import { PatternAvatar } from "../groups/PatternAvatar";
import { contactCollisions, contactsLine, type SameNameCopy } from "./nameCues";
import { Icon, type IconName } from "../shell/primitives/icons";
import { VisuallyHidden } from "../shell/primitives/VisuallyHidden";
import type { ConversationCopy } from "./copy";
import { DeliveryIndicator, isSettled, type DeliveryDisplay } from "./delivery";
import type { ConversationDigest } from "./hooks";
import type { OrganizeControl } from "./organize";
import { HOLD_MS, MessageActionsSheet, SLOP_PX, type MessageAction } from "./touchActions";
import "./conversations.css";
import "../groups/groups.css";

export interface ConversationListProps {
  readonly conversations: readonly ConversationSummary[];
  readonly selectedId: ConversationId | null;
  readonly onSelect: (id: ConversationId) => void;
  readonly copy: ConversationCopy;
  readonly unread?: ReadonlyMap<ConversationId, number>;
  /** The state of the newest message you sent; only an unsettled one (or a refused one) is shown, so a row stays calm. */
  readonly lastDelivery?: ReadonlyMap<ConversationId, DeliveryDisplay>;
  /** The latest message of each chat (see `useConversationDigests`). */
  readonly digests?: ReadonlyMap<ConversationId, ConversationDigest>;
  /** Unsent text per chat: shown after "Draft:" in place of the latest message. */
  readonly drafts?: ReadonlyMap<ConversationId, string>;
  /** Rows that are groups, with their accessible name ("Group, 3 people"): they get a small people marker next to the name. */
  readonly marks?: ReadonlyMap<ConversationId, string>;
  /** The marker of a marked row that is not a group (a channel); without an entry it is the people marker. */
  readonly markIcons?: ReadonlyMap<ConversationId, IconName>;
  /** With it, contacts who show the same name or names that look alike get a pattern, "1 of 2" and one calm line above the list (ADR-0197). Group rows are not compared. */
  readonly sameNameCopy?: SameNameCopy;
  /** Chats muted on this device now (ADR-0311): a small muted mark, and the unread count drawn quietly. */
  readonly muted?: ReadonlySet<ConversationId>;
  /** Chats pinned on this device (ADR-0384): a small pin mark. The host gives the rows in the order to show. */
  readonly pinned?: ReadonlySet<ConversationId> | undefined;
  /** Chats the person marked unread: a dot where there is no count. */
  readonly markedUnread?: ReadonlySet<ConversationId> | undefined;
  /** Groups with an unread message that mentions you: an "@" mark, muted or not (ADR-0393). */
  readonly mentioned?: ReadonlySet<ConversationId> | undefined;
  /** With it, a row has a menu: right click, press and hold, the menu key or Shift+F10. */
  readonly organizeFor?: ((id: ConversationId) => OrganizeControl | undefined) | undefined;
}

/**
 * The order the rows had when the press began: a message arriving under a finger must not move another row there, or the tap is lost
 * (the press and the lift land on different rows) or opens the wrong chat. Rows that are new since go to the end until the press is over.
 */
function inHeldOrder(conversations: readonly ConversationSummary[], held: readonly ConversationId[]): readonly ConversationSummary[] {
  const at = new Map(held.map((id, i) => [id, i]));
  return [...conversations].sort((a, b) => (at.get(a.id) ?? held.length) - (at.get(b.id) ?? held.length));
}

/** Single-select listbox; focus stays on the listbox and `aria-activedescendant` tracks the active row. */
export function ConversationList({ conversations: latest, selectedId, onSelect, copy, unread, lastDelivery, digests, drafts, marks, markIcons, sameNameCopy, muted, pinned, markedUnread, mentioned, organizeFor }: ConversationListProps) {
  const photoOf = usePhotoSource();
  const base = useId();
  const [activeIndex, setActive] = useState(() => Math.max(0, latest.findIndex((c) => c.id === selectedId)));
  const [held, hold] = usePressHeld<readonly ConversationId[]>();
  const conversations = held === null ? latest : inHeldOrder(latest, held);
  const [menuId, setMenuId] = useState<ConversationId | null>(null);
  // After a menu action the keyboard stays on the same chat, wherever pinning has moved it.
  const [followId, setFollow] = useState<ConversationId | null>(null);
  const press = useRef<{ readonly x: number; readonly y: number; readonly timer: ReturnType<typeof setTimeout> } | null>(null);
  // Set when a press has opened the menu, so the click that follows the lift does not also open the chat.
  const opened = useRef(false);
  const stopHold = (): void => { if (press.current !== null) { clearTimeout(press.current.timer); press.current = null; } };
  useEffect(() => stopHold, []);
  if (conversations.length === 0) return <p className="om-conv-list__empty">{copy.list.empty}</p>;
  const followed = followId === null ? -1 : conversations.findIndex((c) => c.id === followId);
  const active = followed >= 0 ? followed : Math.min(activeIndex, conversations.length - 1);
  const names = sameNameCopy === undefined ? null : contactCollisions(conversations, (id) => marks?.has(id) === true);
  const nameOf = (c: ConversationSummary): string => { const n = shownName(c); const s = names?.of(c.id) ?? null; return s === null || sameNameCopy === undefined ? n : sameNameCopy.of(n, s.index, s.of); };
  const optionId = (i: number): string => `${base}-opt-${String(i)}`;
  const activate = (i: number): void => { setFollow(null); setActive(i); };
  const openMenu = (i: number): boolean => {
    const c = conversations[i];
    if (c === undefined || organizeFor?.(c.id) === undefined) return false;
    activate(i);
    setMenuId(c.id);
    return true;
  };
  const down = (e: PointerEvent<HTMLDivElement>, i: number): void => {
    opened.current = false;
    stopHold();
    if (organizeFor === undefined || e.pointerType === "mouse" || !e.isPrimary) return;
    press.current = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { press.current = null; opened.current = openMenu(i); }, HOLD_MS) };
  };
  const moved = (e: PointerEvent<HTMLDivElement>): void => {
    const p = press.current;
    if (p !== null && (Math.abs(e.clientX - p.x) > SLOP_PX || Math.abs(e.clientY - p.y) > SLOP_PX)) stopHold();
  };
  // Lifting the finger after a hold must not click whatever the menu has just drawn under it.
  const touchEnd = (e: TouchEvent<HTMLDivElement>): void => { if (opened.current && e.cancelable) e.preventDefault(); };

  const menuRow = menuId === null ? undefined : conversations.find((c) => c.id === menuId);
  const control = menuRow === undefined ? undefined : organizeFor?.(menuRow.id);
  const actions: readonly MessageAction[] = control === undefined || menuRow === undefined ? [] : [
    { key: "pin", icon: "pinned" as const, label: control.pinned ? copy.list.actions.unpin : copy.list.actions.pin, run: () => { setFollow(menuRow.id); control.setPinned(!control.pinned); } },
    // A chat with new messages is unread already, so there is nothing to mark.
    ...(control.markedUnread ? [{ key: "read", icon: "check" as const, label: copy.list.actions.markRead, run: () => { control.setMarkedUnread(false); } }]
      : (unread?.get(menuRow.id) ?? 0) > 0 ? [] : [{ key: "unread", icon: "chat" as const, label: copy.list.actions.markUnread, run: () => { control.setMarkedUnread(true); } }]),
    ...(control.openFolders === undefined ? [] : [{ key: "folders", icon: "folder" as const, label: copy.list.actions.folders, run: control.openFolders }]),
    ...(control.block === undefined ? [] : [{ key: "block", icon: "shieldX" as const, label: control.block.blocked ? copy.list.actions.unblock : copy.list.actions.block, run: control.block.ask }]),
  ];

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const last = conversations.length - 1;
    const move = (i: number): void => { e.preventDefault(); activate(Math.max(0, Math.min(last, i))); };
    switch (e.key) {
      case "ArrowDown": move(active + 1); break;
      case "ArrowUp": move(active - 1); break;
      case "Home": move(0); break;
      case "End": move(last); break;
      case "Enter":
      case " ": {
        e.preventDefault();
        const c = conversations[active];
        if (c) onSelect(c.id);
        break;
      }
      case "ContextMenu":
      case "F10": {
        if ((e.key !== "F10" || e.shiftKey) && openMenu(active)) e.preventDefault();
        break;
      }
      default: break;
    }
  };

  return (
    <>
    {names === null || sameNameCopy === undefined || names.groups.length === 0 ? null : (
      <div className="om-conv-list__samename">{names.groups.map((g) => <p key={g.name + g.kind} className="om-group-samename" data-samename={g.kind}><bdi>{contactsLine(sameNameCopy, { ...g, index: 1, of: g.count })}</bdi></p>)}</div>
    )}
    <div role="listbox" tabIndex={0} aria-label={copy.list.label} aria-activedescendant={optionId(active)} className="om-conv-list" onKeyDown={onKeyDown}
      onPointerDown={(e) => { if (e.button === 0) hold(conversations.map((c) => c.id)); }}>
      {conversations.map((c, i) => {
        const count = unread?.get(c.id) ?? 0;
        const quiet = muted?.has(c.id) === true;
        const stuck = pinned?.has(c.id) === true;
        const dot = count === 0 && markedUnread?.has(c.id) === true;
        const digest = digests?.get(c.id);
        const delivery = lastDelivery?.get(c.id) ?? digest?.lastDelivery ?? undefined;
        const unsettled = delivery !== undefined && !isSettled(delivery) ? delivery : undefined;
        const draft = c.id === selectedId ? "" : (drafts?.get(c.id)?.replace(/\s+/g, " ").trim() ?? "");
        const preview = draft !== "" ? { lead: copy.list.draft, text: plainOf(draft) } : digest !== undefined && digest.lastText !== null ? { lead: digest.lastFromBackup === true ? copy.list.backup : digest.lastFromMe ? copy.list.you : "", text: digest.lastText || copy.reply.attachment } : null;
        return (
          <div
            key={c.id} id={optionId(i)} role="option" aria-selected={c.id === selectedId} data-active={i === active ? "true" : undefined}
            data-unread={count > 0 || dot ? "true" : undefined} data-pinned={stuck ? "true" : undefined} data-muted={quiet ? "true" : undefined} data-draft={draft !== "" ? "true" : undefined} className="om-conv-list__row"
            onClick={() => { if (opened.current) { opened.current = false; return; } activate(i); onSelect(c.id); }}
            onPointerDown={(e) => { down(e, i); }} onPointerMove={moved} onPointerUp={stopHold} onPointerCancel={stopHold} onTouchEnd={touchEnd}
            // A right click, and the long press Android reports this way.
            onContextMenu={(e) => { const pressing = press.current !== null; stopHold(); if (organizeFor?.(c.id) === undefined) return; e.preventDefault(); if (menuId !== null) return; openMenu(i); if (pressing) opened.current = true; }}
          >
            {names?.of(c.id) == null ? <Avatar name={shownName(c)} photo={photoOf(c.id, c.photoTag)} /> : <PatternAvatar seed={c.id} />}
            <span className="om-conv-list__main">
              <span className="om-conv-list__top">
                <span className="om-conv-list__name">{marks?.has(c.id) ? <span className="om-group-mark"><Icon name={markIcons?.get(c.id) ?? "users"} size={16} /><VisuallyHidden>{marks.get(c.id)}</VisuallyHidden></span> : null}<bdi>{nameOf(c)}</bdi></span>
                <span className="om-conv-list__meta">
                  {stuck ? <span className="om-conv-list__pinned"><Icon name="pinned" size={14} /><VisuallyHidden>{copy.list.pinned}</VisuallyHidden></span> : null}
                  {quiet ? <span className="om-conv-list__muted"><Icon name="bellOff" size={14} /><VisuallyHidden>{copy.list.muted}</VisuallyHidden></span> : null}
                  {c.notices.length > 0 ? <span className="om-conv-list__notice" data-security-notice="true"><span aria-hidden="true">!</span><VisuallyHidden>{copy.list.securityNotice}</VisuallyHidden></span> : null}
                  {c.lastMessageAt === null ? null : <span className="om-conv-list__time">{copy.view.formatTime(c.lastMessageAt)}</span>}
                </span>
              </span>
              <span className="om-conv-list__bottom">
                <span className="om-conv-list__preview" data-empty={preview === null ? "true" : undefined}>
                  {preview === null ? (c.joinedByInvite === true ? copy.list.joinedByInvite : copy.list.noActivity) : <>{preview.lead === "" ? null : <span className="om-conv-list__lead">{preview.lead} </span>}{preview.text}</>}
                </span>
                {unsettled ? <DeliveryIndicator delivery={unsettled} copy={copy.delivery} /> : null}
                {mentioned?.has(c.id) === true ? <span className="om-conv-list__mention"><span aria-hidden="true">@</span><VisuallyHidden>{copy.list.mentioned}</VisuallyHidden></span> : null}
                {count > 0 ? <span className="om-conv-list__unread"><span aria-hidden="true">{count > 99 ? "99+" : count}</span><VisuallyHidden>{copy.list.unread(count)}</VisuallyHidden></span> : null}
                {dot ? <span className="om-conv-list__unread om-conv-list__unread--dot"><VisuallyHidden>{copy.list.markedUnread}</VisuallyHidden></span> : null}
              </span>
            </span>
          </div>
        );
      })}
    </div>
    {menuRow === undefined || control === undefined ? null : <MessageActionsSheet title={nameOf(menuRow)} closeLabel={copy.list.actions.close} onClose={() => { setMenuId(null); }} actions={actions} />}
    </>
  );
}

import { plainOf } from "./markup";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ConversationId, ConversationTimelineItem, ConversationView, GroupId, MessageId } from "@om/platform-api";
import { Button } from "../shell/primitives/Button";
import { Icon } from "../shell/primitives/icons";
import { IconButton } from "../shell/primitives/IconButton";
import { Text } from "../shell/primitives/Text";
import { useChangeFeed } from "../groups/hooks";
import { groupApiOf } from "../groups/services";
import type { ConversationCopy } from "./copy";
import { useUnexpired } from "./disappearing";
import type { ConversationServices } from "./services";
import { readStarKey } from "./star";

/** A chat or group a starred message can be in, by the name its row shows. */
export interface StarredChat { readonly id: ConversationId; readonly name: string; readonly group: boolean }

interface Found { readonly chat: StarredChat; readonly message: MessageId; readonly text: string; readonly at: number; readonly outgoing: boolean; readonly expiresAt?: number }

/** The starred messages, newest first, read from the chats as they are now; none of their text is kept after this list closes. */
export function StarredList({ services, stars, chats, copy, onBack, onOpen, onUnstar }: {
  readonly services: ConversationServices;
  readonly stars: ReadonlySet<string>;
  readonly chats: readonly StarredChat[];
  readonly copy: ConversationCopy;
  readonly onBack: () => void;
  readonly onOpen: (chat: ConversationId, message: MessageId) => void;
  readonly onUnstar: (chat: ConversationId, message: MessageId) => void;
}) {
  const wanted = useMemo(() => {
    const out = new Map<ConversationId, Set<MessageId>>();
    for (const key of stars) {
      const ref = readStarKey(key);
      if (ref === null) continue;
      const set = out.get(ref.chat) ?? new Set<MessageId>();
      set.add(ref.message);
      out.set(ref.chat, set);
    }
    return out;
  }, [stars]);
  const oneToOne = chats.filter((c) => !c.group && wanted.has(c.id)).map((c) => c.id).join("\u0000");
  const [timelines, setTimelines] = useState<ReadonlyMap<ConversationId, readonly ConversationTimelineItem[]>>(() => new Map());
  useEffect(() => {
    let alive = true;
    const unsubs: (() => void)[] = [];
    const put = (id: ConversationId, timeline: ConversationView["timeline"]): void => { if (alive) setTimelines((prev) => new Map(prev).set(id, timeline)); };
    for (const conversationId of oneToOne === "" ? [] : oneToOne.split("\u0000") as ConversationId[]) {
      const q = { kind: "GetConversationView", ctx: services.ctx, conversationId } as const;
      const refresh = (): void => { services.client.query(q).then((view) => { put(conversationId, view.timeline); }, () => { put(conversationId, []); }); };
      refresh();
      try { unsubs.push(services.client.subscribe(q, refresh)); } catch { /* a stale context after a profile switch */ }
    }
    return () => { alive = false; for (const u of unsubs) u(); };
  }, [services.client, services.ctx, oneToOne]);
  const groups = groupApiOf(services);
  const [tick, setTick] = useState(0);
  useChangeFeed(groups ?? undefined, services.ctx.profileId, groups !== null, useCallback(() => { setTick((n) => n + 1); }, []));
  const found = useMemo(() => {
    // `tick` is a re-read trigger, not an input.
    // eslint-disable-next-line @typescript-eslint/no-meaningless-void-operator
    void tick;
    const out: Found[] = [];
    for (const chat of chats) {
      const ids = wanted.get(chat.id);
      if (ids === undefined) continue;
      if (chat.group) {
        let messages: ReturnType<NonNullable<typeof groups>["messages"]> = [];
        try { messages = groups?.messages(services.ctx, chat.id as string as GroupId) ?? []; } catch { /* a stale context */ }
        for (const m of messages) {
          if (!ids.has(m.id as MessageId) || m.redacted === true) continue;
          out.push({ chat, message: m.id as MessageId, text: plainOf(m.text), at: m.atMs, outgoing: m.outgoing, ...(m.expiresAt === undefined ? {} : { expiresAt: m.expiresAt }) });
        }
      } else {
        for (const i of timelines.get(chat.id) ?? []) {
          if (!ids.has(i.messageId) || i.retention === "view_once") continue;
          out.push({ chat, message: i.messageId, text: plainOf(i.text), at: i.sentAt, outgoing: i.direction === "outgoing", ...(i.expiresAt === undefined ? {} : { expiresAt: i.expiresAt }) });
        }
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }, [chats, wanted, timelines, groups, services.ctx, tick]);
  const shown = useUnexpired(found);
  const loading = oneToOne !== "" && oneToOne.split("\u0000").some((id) => !timelines.has(id as ConversationId));
  return (
    <section className="om-conv-archived om-starred" aria-labelledby="om-starred-h">
      <div className="om-page om-conv-archived__head">
        <Button variant="quiet" onClick={onBack}>{copy.star.back}</Button>
        <Text as="h2" size="md" weight="bold" id="om-starred-h">{copy.star.title}</Text>
      </div>
      {shown.length === 0 ? (loading ? null : <div className="om-page"><Text as="p" tone="secondary">{copy.star.empty}</Text></div>) : (
        <ul className="om-starred__list">
          {shown.map((f) => (
            <li key={`${f.chat.id}\n${f.message}`} className="om-starred__item">
              <button type="button" className="om-starred__open" onClick={() => { onOpen(f.chat.id, f.message); }}>
                <span className="om-starred__who"><bdi>{f.chat.name}</bdi><time dateTime={new Date(f.at).toISOString()}>{copy.view.formatTime(f.at)}</time></span>
                <span className="om-starred__text">{f.outgoing ? `${copy.list.you} ` : ""}<bdi>{f.text.trim() === "" ? copy.reply.attachment : f.text}</bdi></span>
              </button>
              <IconButton label={`${copy.star.unstar}: ${f.text.trim() === "" ? copy.reply.attachment : Array.from(f.text).slice(0, 40).join("")}`} icon={<Icon name="starred" size={18} />} onClick={() => { onUnstar(f.chat.id, f.message); }} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

import { useCallback, useMemo, useState } from "react";
import type { GroupApi, GroupDetailView, GroupScopeView } from "@om/platform-api";
import { Text } from "../shell/primitives/Text";
import type { ConversationServices } from "../conversations/services";
import type { GroupsCopy } from "./copy";
import { useChangeFeed } from "./hooks";
import { groupApiOf } from "./services";
import "./groups.css";

export interface RoomScopeProps {
  readonly services: ConversationServices;
  readonly copy: GroupsCopy;
  readonly detail: GroupDetailView;
}

type ScopeApi = GroupApi & Required<Pick<GroupApi, "scope">>;

/** The groups path with the Room's scope view, or null: a release client has none, and then nothing is shown. */
export function roomScopeApiOf(s: ConversationServices): ScopeApi | null {
  const api = groupApiOf(s);
  return api?.scope !== undefined ? (api as ScopeApi) : null;
}

const NONE: readonly never[] = [];

/**
 * A Room's services and bridges (ADR-0303 slice 4), engineering build only. Everything is read from Core's Room state, which every
 * member's device builds from the same messages, so a change another member makes shows here once it arrives (the change feed re-reads).
 */
export function RoomScope({ services, copy, detail }: RoomScopeProps) {
  const api = roomScopeApiOf(services);
  const c = copy.scope;
  const id = detail.summary.conversationId;
  const [tick, setTick] = useState(0);
  const reread = useCallback(() => { setTick((n) => n + 1); }, []);
  useChangeFeed(api ?? undefined, services.ctx.profileId, api !== null, reread, false);
  const scope = useMemo(() => {
    // `tick` is a re-read trigger, not an input.
    // eslint-disable-next-line @typescript-eslint/no-meaningless-void-operator
    void tick;
    if (api === null) return NONE;
    try { return api.scope(services.ctx, id); } catch { return NONE; }
  }, [api, services.ctx, id, tick]);
  if (api === null) return null;
  const serviceRows = scope.filter((v) => v.object === "service");
  const bridgeRows = scope.filter((v) => v.object === "bridge");

  return (
    <section className="om-room-scope" aria-labelledby="om-room-scope-title">
      <Text as="h3" size="md" weight="bold" id="om-room-scope-title">{c.title}</Text>
      <Text as="p" size="sm" tone="secondary">{c.note}</Text>
      <ScopeList copy={copy} heading={c.services} empty={c.noServices} rows={serviceRows} count={c.installs} />
      <ScopeList copy={copy} heading={c.bridges} empty={c.noBridges} rows={bridgeRows} count={c.mappings} />
    </section>
  );
}

function ScopeList({ copy, heading, empty, rows, count }: { readonly copy: GroupsCopy; readonly heading: string; readonly empty: string; readonly rows: readonly GroupScopeView[]; readonly count: (n: number) => string }) {
  const c = copy.scope;
  return (
    <>
      <Text as="h4" size="md" weight="bold">{heading}</Text>
      {rows.length === 0 ? <Text as="p">{empty}</Text> : (
        <ul className="om-room-scope__list">
          {rows.map((v) => (
            <li key={v.id} className="om-room-scope__row">
              <Text as="p" weight="bold"><code>{v.id.slice(0, 12)}</code></Text>
              {v.frozen || v.headVersion === null ? <Text as="p">{c.frozen}</Text> : <Text as="p" size="sm">{c.version(v.headVersion)} · {c.endpoints(v.usableEndpoints)}</Text>}
              <Text as="p" size="sm" tone="secondary">{count(v.records.length)}</Text>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

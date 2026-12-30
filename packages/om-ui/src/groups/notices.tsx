import type { GroupNoticeView } from "@om/platform-api";
import type { GroupsCopy } from "./copy";
import "./groups.css";

/** The words of one change: who was added, removed or made something has its own line; any other field says what it is now. */
function noticeText(n: GroupsCopy["notices"], who: string, whom: (account: string) => string | null, ch: GroupNoticeView["changes"][number]): string {
  if (ch.field === "admin_added" || ch.field === "admin_removed") return n.admin(who, whom(ch.field === "admin_added" ? ch.to : ch.from), ch.field === "admin_added");
  if (ch.field === "in_charge_added") return n.inCharge(who, whom(ch.to));
  if (ch.field === "in_charge_removed") return n.ownerRemoved(who, whom(ch.from));
  if (ch.field === "member_added") return n.memberAdded(who, whom(ch.to));
  if (ch.field === "member_removed") return n.memberRemoved(who, whom(ch.from));
  if (ch.field === "bot_added") return n.botAdded(who);
  if (ch.field === "bot_removed") return n.botRemoved(who);
  if (ch.field === "admin_rights") return n.adminRights(who, whom(ch.to));
  if (ch.field === "change_not_kept") return n.notKept;
  if (ch.field === "person_blocked" || ch.field === "person_unblocked" || ch.field === "person_paused" || ch.field === "person_unpaused" || ch.field === "person_limits") return n.person[ch.field](who, whom(ch.to));
  if (ch.field === "link_added") return n.linkAdded(who);
  if (ch.field === "link_ended") return n.linkEnded(who);
  if (ch.field === "slow_mode" && (ch.to === "off" || /^[1-9]\d*$/.test(ch.to))) return n.slowMode(who, ch.to === "off" ? null : Number(ch.to));
  if (ch.field === "disappearing_timer" && (ch.to === "off" || /^[1-9]\d*$/.test(ch.to))) return n.timer(who, ch.to === "off" ? null : Number(ch.to));
  return n.line(who, n.field[ch.field] ?? n.field["_"] ?? "", n.value(ch.field, ch.to));
}

/** A change of the group's settings or people, said as a system line. A loosening is marked in words (never colour alone). */
export function NoticeLine({ copy, notice, who, whom, when }: {
  readonly copy: GroupsCopy; readonly notice: GroupNoticeView; readonly who: string; readonly whom: (account: string) => string | null;
  /** Shown before the change in "Recent changes". */
  readonly when?: string;
}) {
  const n = copy.notices;
  return (
    <li className="om-group-notice" aria-label={n.label}>
      {when === undefined ? null : <p className="om-group-notice__line">{when}</p>}
      {notice.changes.map((ch) => (
        <p key={`${ch.field}-${ch.from}-${ch.to}`} className="om-group-notice__line" data-loosened={ch.loosened ? "true" : undefined}>
          {ch.loosened ? <strong className="om-group-notice__mark">{n.loosened}</strong> : null}
          {ch.loosened ? " " : null}<bdi>{noticeText(n, who, whom, ch)}</bdi>
        </p>
      ))}
    </li>
  );
}

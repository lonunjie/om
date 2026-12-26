// Settings > Message delivery: who uses this Beacon as a first home, with a way to remove them (ADR-0354).
import { useCallback, useEffect, useState } from "react";
import { Button, Text, type GuestItem, type GuestsServices } from "@om/ui";
import { guestsListCopy as c } from "../copy/en";

const day = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });

export function GuestsList({ services }: { readonly services: GuestsServices }) {
  const [items, setItems] = useState<readonly GuestItem[] | null | "unavailable" | undefined>(undefined);
  const [problem, setProblem] = useState(false);
  const load = useCallback((): void => { services.list().then(setItems, () => { setItems(null); }); }, [services]);
  useEffect(() => { load(); }, [load]);
  if (items === "unavailable") return null;
  const shown = items?.filter((g) => g.state !== "expired") ?? [];
  return (
    <section className="om-settings__group om-guests" aria-labelledby="om-guests-h">
      <Text as="h3" id="om-guests-h" weight="bold">{c.heading}</Text>
      <Text as="p" size="sm" tone="secondary">{c.intro}</Text>
      {items === undefined ? null : items === null ? <Text as="p" role="alert">{c.loadFailed}</Text> : shown.length === 0 ? <Text as="p">{c.none}</Text> : (
        <ul className="om-settings__list">
          {shown.map((g) => (
            <li key={g.id}>
              <Text as="span">{c.joined(day(g.joinedAt))} · {c.state[g.state]}</Text>
              {g.state === "live" ? (
                <Button variant="quiet" aria-label={c.removeLabel(day(g.joinedAt))} onClick={() => { setProblem(false); void services.remove(g.id).then((ok) => { if (ok) load(); else setProblem(true); }); }}>{c.remove}</Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {problem ? <Text as="p" role="alert">{c.removeFailed}</Text> : null}
      <Text as="p" size="sm" tone="secondary">{c.removeNote}</Text>
    </section>
  );
}

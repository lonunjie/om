// "Your Beacons" (ADR-0470): how many Beacons the signed-in Cloudflare account has, which this profile uses, and removing the others.
// A Beacon this profile uses (the main one or a backup) is never offered for removal, and is refused here too. The permission is kept only
// while the list is open, and handed back when the person is done or leaves the page.
import type { BeaconListServices, ListedBeacon } from "@om/ui";
import { listRelays, relayAddress, removeListedRelay, type AccountBeacon } from "./cloudflareInstall";
import { bucketName } from "./cloudflareStorage";
import { createSignInSession, type SignInInput } from "./cloudflareSetup";

export interface BeaconListInput extends Omit<SignInInput, "origin"> {
  /** Every Beacon address this profile uses, the main one first, including one it is still moving away from. */
  readonly used: readonly string[];
  readonly wait?: (ms: number) => Promise<void>;
}

/** `undefined` where the main Beacon's address is not one that setup makes: OM could not tell which Worker it is. */
export function createBeaconList(input: BeaconListInput): BeaconListServices | undefined {
  const main = input.used[0];
  if (main === undefined || relayAddress(main) === undefined) return undefined;
  const { profile } = input;
  const session = createSignInSession({ ...input, origin: "beacon_list" });
  const key = (url: string): string | undefined => { const a = relayAddress(url); return a === undefined ? undefined : `${a.scriptName}.${a.subdomain}`; };
  const uses = input.used.map(key);
  /** A used address OM cannot match to a Worker (another domain): any of them could be it, so none is offered for removal. */
  const unsure = uses.includes(undefined);
  const useOf = (b: AccountBeacon): ListedBeacon["use"] => {
    const at = b.address === undefined ? -1 : uses.indexOf(key(b.address));
    return at === 0 ? "main" : at > 0 ? "backup" : unsure ? "unsure" : undefined;
  };
  /** The account and the names that may be removed, from the last list. */
  let listed: { readonly accountId: string; readonly removable: Set<string> } | undefined;

  return {
    ...(profile.calls === undefined ? {} : { asksForCalls: true }),
    start: session.start,
    startPending: session.startPending,
    isReturn: session.isReturn,
    async finish(progress, accountId) {
      if (!session.held() && accountId !== undefined) return { kind: "failed", reason: "expired", revokeFailed: false };
      const token = await session.permission(progress);
      if (typeof token !== "string") return token;
      progress("checking");
      const r = await listRelays({ apiBase: profile.apiBase, token, fetch: input.fetch }, accountId);
      if (r.kind === "choose_account") return { kind: "choose_account", accounts: r.accounts };
      if (r.kind !== "listed") {
        const reason = r.kind === "no_account" ? "no_account" : r.status === 0 && r.step === "accounts" ? "blocked" : "deploy";
        return { kind: "failed", reason, revokeFailed: await session.giveBack() };
      }
      const beacons = r.beacons.map((b): ListedBeacon => {
        const use = useOf(b);
        return { name: b.script, ...(profile.storage === undefined ? {} : { files: bucketName(b.script) }), ...(b.changedAt === undefined ? {} : { changedAt: b.changedAt }), ...(use === undefined ? {} : { use }) };
      });
      listed = { accountId: r.accountId, removable: new Set(beacons.filter((b) => b.use === undefined).map((b) => b.name)) };
      return { kind: "listed", beacons, mainElsewhere: !unsure && !beacons.some((b) => b.use === "main") };
    },
    async remove(name) {
      if (listed === undefined || !session.held() || !listed.removable.has(name)) return "failed";
      const token = await session.permission(() => undefined);
      if (typeof token !== "string") return "failed";
      const r = await removeListedRelay({ apiBase: profile.apiBase, token, fetch: input.fetch }, listed.accountId, name, input.wait, profile.calls !== undefined);
      if (r.kind !== "removed") return r.kind === "unknown" ? "unknown" : "failed";
      listed.removable.delete(name);
      return "removed";
    },
    async done() {
      listed = undefined;
      return session.giveBack();
    },
  };
}

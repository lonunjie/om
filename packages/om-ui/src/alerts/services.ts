/** What the Alerts screen needs from its host (structural: the web host implements it in `core/pushAlerts.ts`). */
export type AlertsAvailability = "ready" | "no_browser" | "needs_install" | "no_home" | "many_profiles" | "unfinished";
export type EnableResult = "enabled" | "denied" | "refused" | "full" | "unreachable" | "failed" | "unavailable";
export interface AlertsStatus { readonly on: boolean; readonly permission: "granted" | "denied" | "default"; readonly maxOk: boolean }

export interface AlertsServices {
  availability(): Promise<AlertsAvailability>;
  status(): Promise<AlertsStatus>;
  enable(o: { readonly confirmedMaximum: boolean }): Promise<EnableResult>;
  disable(): Promise<void>;
  /** Renews the Home's registration at start (when on); not at Maximum unless the person confirmed. */
  refresh(o: { readonly maximum: boolean }): Promise<void>;
  /** Closed-app alerts for channels (ADR-0365 amendment); absent where they cannot be offered, as in the Android app. */
  readonly channels?: ChannelAlerts;
}

/** A channel page the person's Home looks at, as `om.relay.watch.v1` names it. */
export interface ChannelWatch {
  readonly base: string;
  readonly publication: string;
  readonly log: string;
  readonly page: number;
  readonly etag?: string | undefined;
  readonly more?: boolean | undefined;
}

export interface ChannelAlerts {
  /** `off`: notifications are off on this device. `none`: the Home or this device cannot do it. */
  state(): Promise<"ready" | "off" | "none">;
  /** Replaces what is watched for this device. False when it was not taken. */
  set(watches: readonly ChannelWatch[]): Promise<boolean>;
}

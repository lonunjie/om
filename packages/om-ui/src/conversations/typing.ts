/**
 * Typing hints (ADR-0204, ADR-0235, adopted for engineering by ADR-0288). Core holds the two switches and every timing rule; this
 * is only what the UI needs to show them and to report the composer. The host supplies it behind a flag that is off in releases,
 * and only a host that can carry hints on an already open direct channel supplies it at all. Hints never travel through a Home.
 */
export interface TypingPrefsView {
  /** Let the other person see when I am typing. */
  readonly send: boolean;
  /** Show me when the other person is typing. */
  readonly show: boolean;
}

export type TypingSetResult =
  | { readonly prefs: TypingPrefsView }
  /** Maximum Privacy: Core asks for the separate step that says activity timing is shared. Nothing changed. The confirm surface
   * sends the same change again with Core's single-use `ticket` (it names only this change and lapses after five minutes). */
  | { readonly acknowledgementNeeded: true; readonly ticket: number };

export interface TypingService {
  prefs(): Promise<TypingPrefsView>;
  /** Answers with what Core now holds, never with what was asked for. Rejects when Core could not be reached or kept it. */
  set(prefs: TypingPrefsView, ticket?: number): Promise<TypingSetResult>;
  /** The composer of this conversation changed and is not empty. Does nothing unless Core allows a hint now. */
  input(conversationId: string): void;
  /** The composer was sent, cleared or left. */
  done(conversationId: string): void;
  /** Called whenever the other person's hint starts or stops showing. Returns the unsubscribe. */
  watch(conversationId: string, onVisible: (visible: boolean) => void): () => void;
}

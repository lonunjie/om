// SPDX-License-Identifier: MPL-2.0

/** The words of live location and status (ADR-0405). */
export interface LiveCopy {
  /** Above the three time choices, under "send this place once". */
  readonly offer: string;
  readonly for15Minutes: string;
  readonly for1Hour: string;
  readonly for8Hours: string;
  /** Said before sharing starts: it works only while OM is open. */
  readonly hint: string;
  /** The words of the message, which an app without live location shows with the place. */
  readonly note: string;
  /** The words that replace them when it ends. */
  readonly endedNote: string;
  readonly card: string;
  readonly ended: string;
  readonly until: (at: number) => string;
  readonly updated: (at: number) => string;
  readonly stop: string;
  readonly stopFailed: string;
  /** Their delivery service cannot take moves quietly. */
  readonly refused: string;
  readonly already: string;
  /** The bar shown while anything is shared. */
  readonly sharing: (first: string, others: number) => string;
  /** Said in the bar when the place cannot be read. */
  readonly noPlace: string;
}

export interface StatusCopy {
  readonly title: string;
  readonly about: string;
  readonly unseen: (n: number) => string;
  readonly back: string;
  readonly add: string;
  readonly words: string;
  readonly placeholder: string;
  readonly who: string;
  readonly all: string;
  readonly post: string;
  readonly cancel: string;
  /** Under the list of people: who sees it, and that nobody is tracked. */
  readonly privacy: string;
  readonly noPeople: string;
  readonly failed: (first: string, others: number) => string;
  readonly yours: string;
  readonly others: string;
  readonly empty: string;
  readonly sentTo: (n: number) => string;
  readonly remove: string;
  readonly removeFailed: string;
  readonly reply: string;
  readonly left: (ms: number) => string;
}

// SPDX-License-Identifier: MPL-2.0
// GIF search (ADR-0475). The host owns every request; the screen only asks. Nothing here runs until the person turns a
// provider on.

export interface GifResult {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly license: string;
  readonly licenseUrl: string;
  /** The page that says who made it and under what terms. */
  readonly pageUrl: string;
  readonly previewUrl: string;
  readonly url: string;
  readonly size: number;
}

export interface GifSource {
  /** The switch belongs to one identity, like its privacy level. */
  enabled(profile: string): boolean;
  setEnabled(profile: string, on: boolean): void;
  search(profile: string, query: string, maxBytes: number, signal: AbortSignal): Promise<readonly GifResult[]>;
  preview(profile: string, result: GifResult, signal: AbortSignal): Promise<Uint8Array>;
  file(profile: string, result: GifResult, signal: AbortSignal): Promise<Uint8Array>;
}

/** Whether a message's text is the credit of a Commons GIF, so the receiver can be offered the same service. */
export const fromCommons = (text: string): boolean => text.includes("commons.wikimedia.org/wiki/File:");

/** The title a credit starts with, for a saved GIF. */
export const creditTitle = (credit: string): string => /^"([^"]+)"/.exec(credit)?.[1] ?? "GIF";

/** The credit that travels with a sent GIF (ADR-0475 point 4). */
export function gifCredit(r: GifResult): string {
  return [`"${r.title}"`, r.author, r.license, r.licenseUrl, r.pageUrl].filter((part) => part !== "").join(" · ");
}

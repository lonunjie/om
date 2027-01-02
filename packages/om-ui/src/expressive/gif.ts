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
  enabled(): boolean;
  setEnabled(on: boolean): void;
  search(query: string, maxBytes: number, signal: AbortSignal): Promise<readonly GifResult[]>;
  preview(result: GifResult, signal: AbortSignal): Promise<Uint8Array>;
  file(result: GifResult, signal: AbortSignal): Promise<Uint8Array>;
}

/** The credit that travels with a sent GIF (ADR-0475 point 4). */
export function gifCredit(r: GifResult): string {
  return [`"${r.title}"`, r.author, r.license, r.licenseUrl, r.pageUrl].filter((part) => part !== "").join(" · ");
}

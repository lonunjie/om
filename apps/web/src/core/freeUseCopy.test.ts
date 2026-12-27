// The free-use notices on Settings > Your Beacon (ADR-0356 as amended): one-line text has no full stop, no infrastructure words, and
// every notice says when the free use starts again.
import { describe, expect, it } from "vitest";
import { freeUseCopy } from "../copy/en";

const resetsAt = 1_800_000_000;
const oneLine = [freeUseCopy.heading, freeUseCopy.today(83, false), freeUseCopy.nearTitle, freeUseCopy.uploadsTitle, freeUseCopy.fullTitle, freeUseCopy.startsAgain(resetsAt), freeUseCopy.counted, freeUseCopy.storedNearTitle, freeUseCopy.storedFullTitle, freeUseCopy.storedNote, freeUseCopy.metric.rows, freeUseCopy.metric.stored];
const bodies = [freeUseCopy.nearBody(resetsAt), freeUseCopy.uploadsBody(resetsAt), freeUseCopy.fullBody(resetsAt)];

describe("free-use notices", () => {
  it("one-line text ends without a full stop", () => {
    for (const line of oneLine) expect(line.endsWith("."), line).toBe(false);
  });

  // The one exception (operator, 2026-12-27): a Beacon at Cloudflare's address says whose free account the figure is for.
  it("names the free Cloudflare account only for a Beacon on Cloudflare's address", () => {
    expect(freeUseCopy.today(83, true)).toBe("Free Cloudflare account: 83% of today's limit used");
    expect(freeUseCopy.today(83, false)).not.toMatch(/cloudflare/i);
  });

  it("use plain words: no relay, Worker, Home or Cloudflare", () => {
    for (const text of [...oneLine, ...bodies, freeUseCopy.storedNearBody, freeUseCopy.storedFullBody]) expect(text, text).not.toMatch(/\brelay|\bworker|\bhome\b|cloudflare/i);
  });

  it("stored data never promises a time", () => {
    for (const body of [freeUseCopy.storedNearBody, freeUseCopy.storedFullBody]) expect(body).not.toMatch(/starts again|until \d/);
  });

  it("each step says what waits and when it starts again", () => {
    const clock = freeUseCopy.startsAgain(resetsAt).replace("Starts again at ", "");
    for (const body of bodies) expect(body).toContain(clock);
    expect(freeUseCopy.nearBody(resetsAt)).toMatch(/photos and files wait first, then new messages/);
    expect(freeUseCopy.uploadsBody(resetsAt)).toMatch(/messages keep arriving/);
    expect(freeUseCopy.fullBody(resetsAt)).toMatch(/read everything already here/);
  });
});

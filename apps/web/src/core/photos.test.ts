// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { ProfileId } from "@om/platform-api";
import { photoCardDue, snoozePhotoCard } from "./photos";

const p = "p1" as ProfileId;
const DAY = 24 * 60 * 60 * 1000;

describe("the guest photo card (ADR-0357)", () => {
  beforeEach(() => { globalThis.localStorage.clear(); });

  it("shows only to a guest with no photo, after their first sent message, and stays once the inviter answers", () => {
    expect(photoCardDue(p, { guest: true, hasPhoto: false, sentNow: false, now: 0 })).toBe(false);
    expect(photoCardDue(p, { guest: false, hasPhoto: false, sentNow: true, now: 0 })).toBe(false);
    expect(photoCardDue(p, { guest: true, hasPhoto: false, sentNow: true, now: 0 })).toBe(true);
    expect(photoCardDue(p, { guest: true, hasPhoto: false, sentNow: false, now: 1 })).toBe(true);
    expect(photoCardDue(p, { guest: true, hasPhoto: true, sentNow: true, now: 1 })).toBe(false);
  });

  it("does not come back for a week after Not now", () => {
    photoCardDue(p, { guest: true, hasPhoto: false, sentNow: true, now: 0 });
    snoozePhotoCard(p, 10 * DAY);
    expect(photoCardDue(p, { guest: true, hasPhoto: false, sentNow: false, now: 16 * DAY })).toBe(false);
    expect(photoCardDue(p, { guest: true, hasPhoto: false, sentNow: false, now: 17 * DAY })).toBe(true);
  });
});

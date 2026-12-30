// The group photo (ADR-0437) on the real Core, three people in browser contexts of their own: Alice picks one, Bob sees it, Carol,
// invited afterwards, gets it from whoever let her in, and removing it leaves initials. The Home sees sealed objects only.
import { crc32, deflateSync } from "node:zlib";
import { expect, test, type Locator } from "@playwright/test";
import { closeAll, createGroup, expectSealedOnly, firstLink, joinGroup, meet, nextLink, openGroup, startPerson, type Person } from "./groups-live-people.ts";

test.use({ baseURL: "http://localhost:4180" });
test.setTimeout(300_000);

const everyone: Person[] = [];
test.afterEach(async () => { await closeAll(everyone.splice(0)); });

/** A plain 64 by 64 picture, made here so that no file is kept in the repository. */
function png(): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(64, 0);
  header.writeUInt32BE(64, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(64 * 3, 0x80)]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(Array<Buffer>(64).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

const headerPhoto = (p: Person): Locator => p.page.locator(".om-conv-view__header img.om-avatar--photo");

test("a group photo reaches members and someone invited later, and goes when it is removed", async ({ browser }) => {
  const alice = await startPerson(browser, "Alice");
  everyone.push(alice);
  const link = await firstLink(alice);
  const bob = await startPerson(browser, "Bob");
  everyone.push(bob);
  await meet(bob, alice, link);
  const carol = await startPerson(browser, "Carol");
  everyone.push(carol);
  await meet(carol, alice, await nextLink(alice));

  await createGroup(alice, "Trip", ["Bob"]);
  await joinGroup(bob, "Trip", "Alice");

  await openGroup(alice, "Trip");
  await alice.page.getByRole("button", { name: /^People in Trip/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: /^More controls/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: /^Name, photo and description/ }).click();
  const profile = alice.page.getByRole("dialog", { name: "Name, photo and description" });
  await profile.locator("input[type=file]").setInputFiles({ name: "trip.png", mimeType: "image/png", buffer: png() });
  await alice.page.getByRole("button", { name: "Use photo" }).click(); // the square is chosen before it is used (ADR-UIUX-0028)
  await expect(profile.getByRole("button", { name: "Change group photo" })).toBeVisible({ timeout: 30_000 });
  await profile.getByRole("button", { name: "Close" }).click();
  await expect(headerPhoto(alice)).toBeVisible({ timeout: 30_000 });

  await openGroup(bob, "Trip");
  await expect(headerPhoto(bob)).toBeVisible({ timeout: 60_000 });

  await alice.page.getByRole("button", { name: /^People in Trip/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: /^People/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: "Invite Carol" }).click();
  await expect(alice.page.getByRole("dialog").getByText("Invited")).toBeVisible();
  await alice.page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await joinGroup(carol, "Trip", "Alice");
  await expect(headerPhoto(carol)).toBeVisible({ timeout: 60_000 });

  await alice.page.getByRole("button", { name: /^People in Trip/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: /^More controls/ }).click();
  await alice.page.getByRole("dialog").getByRole("button", { name: /^Name, photo and description/ }).click();
  await profile.getByRole("button", { name: "Remove photo" }).click();
  await expect(profile.getByRole("button", { name: "Add a group photo" })).toBeVisible({ timeout: 30_000 });
  await profile.getByRole("button", { name: "Close" }).click();
  await openGroup(bob, "Trip");
  await expect(headerPhoto(bob)).toHaveCount(0, { timeout: 60_000 });
  expectSealedOnly(alice, [/Trip/]);
});

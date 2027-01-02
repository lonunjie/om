// SPDX-License-Identifier: AGPL-3.0-or-later
// Throwaway release keys for the install check on GitHub (.github/workflows/beacon.yml). Nothing here is a real key, and a release signed with
// them installs only from a build that was told to trust them (release/build.mjs --test-roots-file).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { delegate, mkOnline, mkRoot, pinOf } from "../../../apps/web/build/testkit.ts";

const dir = process.argv[2];
const roots = [mkRoot(), mkRoot(), mkRoot()];
const online = mkOnline();
const pin = pinOf(roots, 2);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "online.pem"), online.pem);
writeFileSync(join(dir, "roots.json"), JSON.stringify({ roots: pin.keys, threshold: pin.threshold }));
writeFileSync(join(dir, "delegation.json"), JSON.stringify(delegate({ roots: roots.slice(0, 2), online, now: Date.now() })));

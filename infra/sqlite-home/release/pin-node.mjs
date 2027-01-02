#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Maintainer step before a Beacon release: pin the newest Node.js of the 24 line, with the checksums nodejs.org publishes.
// Installed Beacons get it with the next signed release; they never download a runtime of their own accord.
import { writeFileSync } from "node:fs";

const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`); return r.text(); };
const version = JSON.parse(await get("https://nodejs.org/dist/index.json")).find((r) => r.version.startsWith("v24.")).version;
const sums = await get(`https://nodejs.org/dist/${version}/SHASUMS256.txt`);
const sha256 = Object.fromEntries(["x64", "arm64"].map((a) => [a, new RegExp(`^([0-9a-f]{64})  node-${version}-linux-${a}\\.tar\\.gz$`, "m").exec(sums)[1]]));
writeFileSync(new URL("node.json", import.meta.url), JSON.stringify({ version: version.slice(1), sha256 }, null, 2) + "\n");
console.log(`pinned Node.js ${version}`);

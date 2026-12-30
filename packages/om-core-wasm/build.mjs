// Builds crates/om-wasm for wasm32-unknown-unknown (release, with om-core/production) and copies it to dist/om_wasm.wasm with a SHA-256
// manifest. Uses the pinned toolchain in rust-toolchain.toml; never installs anything.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
// OM_WASM_TARGET_DIR and OM_WASM_OUT_DIR let the reproducibility check build into scratch directories (a cold, separate target dir per build).
const targetDir = process.env.OM_WASM_TARGET_DIR ?? join(root, "target");
const outDir = process.env.OM_WASM_OUT_DIR ?? join(here, "dist");
const env = { ...process.env, PATH: `/opt/homebrew/opt/rustup/bin:${process.env.PATH ?? ""}`, ...(process.env.OM_WASM_TARGET_DIR === undefined ? {} : { CARGO_TARGET_DIR: targetDir }) };
// `om-core/production` is the R-072 marker: it turns a test-only feature (insecure RNG, loopback provider) into a
// compile error, so the shipped artifact is built under that guard rather than by convention.
// `--groups` builds the variant with the OpenMLS engine (`groups-openmls`, ADR-0187, a proposed delegated draft) to
// dist/om_wasm_groups.wasm. It is never the default artifact and never what `make core-wasm` ships.
const groups = process.argv.includes("--groups");
const expressive = process.argv.includes("--expressive");
// `--scope-engines` builds the engineering artifact that carries the services, bridges, topics, moderation and LAN engines, and the group engine,
// (feature `scope-engines`, off in every release) to dist/om_wasm_scope.wasm. Never bundled into the web app.
const scope = process.argv.includes("--scope-engines");
if ([groups, expressive, scope].filter(Boolean).length > 1) throw new Error("Choose one engineering artifact");
// Core rejects combining its engineering-only scope feature with the production marker.
const features = scope ? ["scope-engines"] : ["om-core/production"];
// The engineering scope artifact also carries the group engine, so the engineering build (ADR-0299) can open the Rooms that
// connected services and bridges live in. Still engineering only: the release modules are unchanged.
if (groups || scope) features.push("groups-openmls");
// Stickers and reactions (expressive media, ADR-0250) are packaged into both release modules (ADR-0341): the base module carries them for
// one-to-one chats and the groups module for Rooms too. The runtime still turns them on only where the build asks (src/core/canary.ts).
if (!scope) features.push("expressive-media");
// History export and import (`portability`, ADR-0256) is packaged into both release modules (ADR-0342): a stateless command over the
// archive reader and writer. The scope artifact already carries it through `scope-engines`.
if (!scope) features.push("portability");
// Same-Wi-Fi delivery (`local-delivery`, ADR-0336, ADR-0339) is packaged into both release modules (ADR-0343): the LAN key fetch, message
// envelopes, file-transfer reducers, frame codec, sealed signal and typing hints. The per-contact choice stays off until the person turns it on.
// The scope artifact already carries it through `scope-engines`.
if (!scope) features.push("local-delivery");
// Channels (`publications`, ADR-0365) are packaged into both release modules: the pinned reader and the one-device writer.
// The scope artifact already carries them through `scope-engines`.
if (!scope) features.push("publications");
// Bots (`services_bots`, ADR-0447) are packaged into both release modules: adding one to a group, and the bot program's commands.
// The scope artifact already carries them through `scope-engines`.
if (!scope) features.push("services");
// `--expressive` keeps its own file name for the browser-path fuzz suite (V-012); it is now the same build as `--groups`.
if (expressive) features.push("groups-openmls");
execFileSync("cargo", ["build", "-p", "om-wasm", "--target", "wasm32-unknown-unknown", "--release", "--locked", "--features", features.join(",")], { cwd: root, env, stdio: "inherit" });
mkdirSync(outDir, { recursive: true });
const name = groups ? "om_wasm_groups.wasm" : scope ? "om_wasm_scope.wasm" : expressive ? "om_wasm_expressive.wasm" : "om_wasm.wasm";
const out = join(outDir, name);
copyFileSync(join(targetDir, "wasm32-unknown-unknown/release/om_wasm.wasm"), out);
const sha256 = createHash("sha256").update(readFileSync(out)).digest("hex");
writeFileSync(join(outDir, `${name}.sha256`), `${sha256}  ${name}\n`);
console.log(`${name} ${sha256}`);

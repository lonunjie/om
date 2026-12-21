// Emits `licenses.txt`: OM's own licence and the notices of every third-party library in this build, read at build time from what
// is really bundled, never kept by hand. JavaScript packages come from the modules Rollup put in the bundle; Rust crates come from
// `cargo metadata` for the Core module (normal dependencies built for wasm32, not dev or build tools). Identical licence texts are
// printed once, with every package that carries them. Shown under Settings > Help and about > Open-source licenses.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Plugin } from "vite";

export const LICENSES_PATH = "licenses.txt";

interface Notice { readonly name: string; readonly version: string; readonly license: string; readonly text: string | null }

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i;

function licenseText(dir: string): string | null {
  let names: string[];
  try { names = readdirSync(dir); } catch { return null; }
  const texts = names.filter((n) => LICENSE_FILE.test(n)).sort().map((n) => {
    try { return readFileSync(join(dir, n), "utf8").trim(); } catch { return ""; }
  }).filter((t) => t !== "");
  return texts.length === 0 ? null : texts.join("\n\n");
}

/** The package directory a bundled module came from, or undefined for OM's own code. */
function packageRoot(id: string): string | undefined {
  const file = id.replace(/\?.*$/, "").replace(/^\0/, "");
  const at = file.lastIndexOf(`${sep}node_modules${sep}`);
  if (at < 0) return undefined;
  const rest = file.slice(at + 14).split(sep);
  const parts = rest[0]?.startsWith("@") ? 2 : 1;
  return file.slice(0, at + 14) + rest.slice(0, parts).join(sep);
}

function jsNotices(ids: Iterable<string>): Notice[] {
  const roots = new Set<string>();
  for (const id of ids) { const r = packageRoot(id); if (r !== undefined) roots.add(r); }
  const out: Notice[] = [];
  for (const root of roots) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: string; version?: string; license?: string };
      if (pkg.name === undefined || pkg.name.startsWith("@om/")) continue;
      out.push({ name: pkg.name, version: pkg.version ?? "", license: pkg.license ?? "see text", text: licenseText(root) });
    } catch { /* a directory without a package.json is part of its parent */ }
  }
  return out;
}

interface CargoPackage { readonly id: string; readonly name: string; readonly version: string; readonly license: string | null; readonly manifest_path: string; readonly targets: readonly { readonly kind: readonly string[] }[] }
interface CargoNode { readonly id: string; readonly deps: readonly { readonly pkg: string; readonly dep_kinds: readonly { readonly kind: string | null }[] }[] }

function rustNotices(repo: string): Notice[] {
  // The features of the release groups module, which carries everything the base module does (packages/om-core-wasm/build.mjs).
  const features = ["om-core/production", "groups-openmls", "expressive-media", "portability", "local-delivery"].join(",");
  const raw = execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--filter-platform", "wasm32-unknown-unknown", "--manifest-path", "crates/om-wasm/Cargo.toml", "--features", features], { cwd: repo, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  const meta = JSON.parse(raw) as { packages: CargoPackage[]; resolve: { nodes: CargoNode[] } };
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const root = meta.packages.find((p) => p.name === "om-wasm");
  if (root === undefined) throw new Error("licenses: om-wasm is not in cargo metadata");
  const seen = new Set<string>([root.id]);
  const todo = [root.id];
  while (todo.length > 0) {
    const node = nodes.get(todo.pop() ?? "");
    for (const d of node?.deps ?? []) {
      if (!d.dep_kinds.some((k) => k.kind === null) || seen.has(d.pkg)) continue; // shipped code only: no dev or build dependencies
      // A procedural macro runs in the compiler and is not in the module, nor is anything only it uses.
      if (byId.get(d.pkg)?.targets.some((t) => t.kind.includes("proc-macro")) === true) continue;
      seen.add(d.pkg);
      todo.push(d.pkg);
    }
  }
  const own = resolve(repo, "crates") + sep;
  return [...seen].map((id) => byId.get(id)).filter((p): p is CargoPackage => p !== undefined && !p.manifest_path.startsWith(own))
    .map((p) => ({ name: p.name, version: p.version, license: p.license ?? "see text", text: licenseText(dirname(p.manifest_path)) }));
}

export function renderLicenses(own: string, groups: readonly { readonly title: string; readonly notices: readonly Notice[] }[]): string {
  const lines = ["OM", "==", "", own.trim(), ""];
  for (const { title, notices } of groups) {
    const sorted = [...notices].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
    lines.push("", title, "=".repeat(title.length), "");
    const byText = new Map<string, Notice[]>();
    for (const n of sorted) {
      const key = n.text ?? `(No license file in the package. License: ${n.license})`;
      byText.set(key, [...(byText.get(key) ?? []), n]);
    }
    for (const [text, ns] of byText) {
      for (const n of ns) lines.push(`${n.name} ${n.version} (${n.license})`);
      lines.push("", text, "", "-".repeat(40), "");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export const licensesPlugin = (opts: { readonly repo: string; readonly strict: boolean }): Plugin => ({
  name: "om-licenses",
  apply: "build",
  generateBundle() {
    const ownPath = join(opts.repo, "LICENSE.md");
    const own = existsSync(ownPath) ? readFileSync(ownPath, "utf8") : "See https://github.com/lonunjie/om";
    let rust: Notice[] = [];
    try { rust = rustNotices(opts.repo); } catch (e) {
      // A signed release always lists the Core's crates; a local build without cargo says so in the file instead.
      if (opts.strict) throw new Error("licenses: cannot list the Core's Rust crates", { cause: e });
    }
    const groups = [{ title: "Libraries in the app (JavaScript)", notices: jsNotices(this.getModuleIds()) }];
    groups.push({ title: "Libraries in OM's Core (Rust)", notices: rust });
    const text = rust.length === 0 && !opts.strict
      ? renderLicenses(own, groups).replace("Libraries in OM's Core (Rust)\n=============================\n", "Libraries in OM's Core (Rust)\n=============================\n\nNot listed in this local build.\n")
      : renderLicenses(own, groups);
    this.emitFile({ type: "asset", fileName: LICENSES_PATH, source: text });
  },
});

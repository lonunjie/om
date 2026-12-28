#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Uploads a signed Android app bundle to one Google Play track through the Play Developer API, on the operator's machine.
// Run by deploy/android-release.sh; see deploy/ANDROID_PLAY.md. No dependencies.
//
//   node deploy/play-upload.mjs check  --key <service account json> --version-code <n> [--track internal]
//   node deploy/play-upload.mjs upload --key <service account json> --version-code <n> --aab <file> [--track internal]
//                                      [--name <release name>] [--notes <text>] [--draft]
//
// check: signs in, opens an edit, reads the tracks and the bundles already there, then deletes the edit. Nothing changes.
// upload: the same, then uploads the bundle, puts it on the track and commits.
// The service account key is read from the file, used to sign one token request and never printed, copied or sent anywhere.
// The app's first bundle must be uploaded by hand in Play Console; the API refuses an app that has none.
import { createHash, createSign } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// One source for the package name: the Android project's own applicationId.
const PACKAGE = (() => {
  const found = /^\s*applicationId\s+"([a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+)"\s*$/m.exec(readFileSync(new URL("../apps/android/app/build.gradle", import.meta.url), "utf8"));
  if (found === null) throw new Error("no applicationId in apps/android/app/build.gradle");
  return found[1];
})();
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const GOOGLE_API = "https://androidpublisher.googleapis.com";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";

export class PlayError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** OM_PLAY_TEST_SERVER points both Google hosts at a local test double; only a loopback address is accepted. */
export const endpoints = (override) => {
  if (override === undefined || override === "") return { api: GOOGLE_API, token: GOOGLE_TOKEN };
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(override)) throw new PlayError("OM_PLAY_TEST_SERVER may only be http://127.0.0.1:<port>");
  return { api: override, token: `${override}/token` };
};

const b64url = (b) => Buffer.from(b).toString("base64url");

/** The signed JWT that a service account trades for a short-lived access token. */
export const assertion = (account, tokenUrl, nowSeconds) => {
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: tokenUrl, iat: nowSeconds, exp: nowSeconds + 3600 }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${claims}`);
  return `${head}.${claims}.${signer.sign(account.private_key).toString("base64url")}`;
};

export const readAccount = (file) => {
  let account;
  try {
    account = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new PlayError(`cannot read the service account key file ${file}`);
  }
  if (account?.type !== "service_account" || typeof account.client_email !== "string" || typeof account.private_key !== "string") {
    throw new PlayError(`${file} is not a service account key (JSON with type "service_account", client_email and private_key)`);
  }
  return account;
};

const call = async (url, { token, method = "GET", json, body, headers = {}, timeoutMs = 60_000 } = {}) => {
  const init = { method, headers: { ...headers }, signal: AbortSignal.timeout(timeoutMs), redirect: "error" };
  if (token !== undefined) init.headers.authorization = `Bearer ${token}`;
  if (json !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(json);
  } else if (body !== undefined) init.body = body;
  const res = await fetch(url, init);
  const text = await res.text();
  let data = {};
  try {
    data = text === "" ? {} : JSON.parse(text);
  } catch {
    data = {};
  }
  if (!res.ok) {
    const why = data?.error?.message ?? data?.error_description ?? `HTTP ${res.status}`;
    throw new PlayError(String(why).slice(0, 500), res.status);
  }
  return data;
};

const signIn = async (account, ep, now) => {
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: assertion(account, ep.token, now) });
  const data = await call(ep.token, { method: "POST", body: body.toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });
  if (typeof data.access_token !== "string") throw new PlayError("Google gave no access token");
  return data.access_token;
};

/** The API calls the internal testing track "qa" or "internal"; use whichever the app lists. */
export const trackName = (wanted, listed) => {
  if (wanted !== "internal") return wanted;
  return listed.includes("internal") || !listed.includes("qa") ? "internal" : "qa";
};

/**
 * One run against one app. `upload` false only checks. Returns what was done; throws PlayError with Google's own words.
 * A version code that Play already has is refused before anything is uploaded.
 */
export const run = async ({ account, versionCode, track = "internal", upload = false, aab, name, notes, draft = false, server, now = Math.floor(Date.now() / 1000), log = () => {} }) => {
  if (!Number.isSafeInteger(versionCode) || versionCode < 1) throw new PlayError("the version code must be a positive whole number");
  if (!/^[A-Za-z0-9:_ -]{1,60}$/.test(track)) throw new PlayError("unusable track name");
  if (notes !== undefined && [...notes].length > 500) throw new PlayError("release notes can be at most 500 characters");
  const ep = endpoints(server);
  const token = await signIn(account, ep, now);
  const base = `${ep.api}/androidpublisher/v3/applications/${PACKAGE}/edits`;
  let edit;
  try {
    edit = (await call(base, { token, method: "POST", json: {} })).id;
  } catch (e) {
    if (e.status === 404) throw new PlayError(`Play has no app ${PACKAGE} that this service account can see. Create the app, upload the first bundle by hand, and give the service account access to it. (${e.message})`, 404);
    if (e.status === 403) throw new PlayError(`the service account may not open this app: check its access under Users and permissions in Play Console, and that the Google Play Developer API is enabled in its Google Cloud project. (${e.message})`, 403);
    throw e;
  }
  if (typeof edit !== "string" || !/^[A-Za-z0-9_-]+$/.test(edit)) throw new PlayError("Google gave no usable edit id");
  const at = `${base}/${edit}`;
  let committed = false;
  try {
    const listed = ((await call(`${at}/tracks`, { token })).tracks ?? []).map((t) => t.track);
    const target = trackName(track, listed);
    const have = ((await call(`${at}/bundles`, { token })).bundles ?? []).map((b) => Number(b.versionCode)).filter((n) => Number.isFinite(n));
    log(`signed in; ${PACKAGE} has ${have.length} bundle(s)${have.length > 0 ? `, highest version code ${Math.max(...have)}` : ""}`);
    if (have.length > 0 && versionCode <= Math.max(...have)) {
      throw new PlayError(`Play already has version code ${Math.max(...have)}, so ${versionCode} would be refused: raise --build, or package a newer web release`);
    }
    if (!upload) return { uploaded: false, track: target, versionCodes: have };

    const bytes = readFileSync(aab);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    log(`uploading ${bytes.length} bytes`);
    const up = await call(`${ep.api}/upload/androidpublisher/v3/applications/${PACKAGE}/edits/${edit}/bundles?uploadType=media`, {
      token, method: "POST", body: bytes, headers: { "content-type": "application/octet-stream" }, timeoutMs: 600_000,
    });
    if (Number(up.versionCode) !== versionCode) throw new PlayError(`the bundle carries version code ${up.versionCode}, not ${versionCode}; nothing was committed`);
    if (typeof up.sha256 === "string" && up.sha256 !== sha256) throw new PlayError("Play received different bytes than were sent; nothing was committed");

    const release = (status) => ({
      track: target,
      releases: [{ versionCodes: [String(versionCode)], status, ...(name ? { name } : {}), ...(notes ? { releaseNotes: [{ language: "en-US", text: notes }] } : {}) }],
    });
    const put = (status) => call(`${at}/tracks/${encodeURIComponent(target)}`, { token, method: "PUT", json: release(status) });
    let status = draft ? "draft" : "completed";
    let heldForReview = false;
    const commit = async () => {
      try {
        await call(`${at}:commit`, { token, method: "POST" });
      } catch (e) {
        if (!/changesNotSentForReview/i.test(e.message)) throw e;
        heldForReview = true;
        await call(`${at}:commit?changesNotSentForReview=true`, { token, method: "POST" });
      }
    };
    try {
      await put(status);
      await commit();
    } catch (e) {
      // An app that has never been published takes draft releases only; the operator then presses the rollout button.
      if (status === "draft" || !/draft app/i.test(e.message)) throw e;
      status = "draft";
      await put(status);
      await commit();
    }
    committed = true;
    return { uploaded: true, track: target, status, heldForReview, sha256 };
  } finally {
    if (!committed) await call(at, { token, method: "DELETE" }).catch(() => {});
  }
};

const main = async (argv) => {
  const [command, ...rest] = argv;
  if (command !== "check" && command !== "upload") throw new PlayError("usage: play-upload.mjs check|upload --key <file> --version-code <n> [--aab <file>] [--track <name>] [--name <name>] [--notes <text>] [--draft]");
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--draft") opts.draft = true;
    else if (["--key", "--version-code", "--aab", "--track", "--name", "--notes"].includes(rest[i]) && rest[i + 1] !== undefined) opts[rest[i].slice(2)] = rest[++i];
    else throw new PlayError(`unknown argument: ${rest[i]}`);
  }
  if (!opts.key) throw new PlayError("--key is needed");
  if (command === "upload" && !opts.aab) throw new PlayError("--aab is needed");
  const result = await run({
    account: readAccount(opts.key), versionCode: Number(opts["version-code"]), track: opts.track ?? "internal", upload: command === "upload",
    aab: opts.aab, name: opts.name, notes: opts.notes, draft: opts.draft === true, server: process.env.OM_PLAY_TEST_SERVER, log: (m) => console.log(m),
  });
  if (!result.uploaded) {
    console.log(`check passed: the service account can release to the "${result.track}" track. Nothing was changed.`);
    return;
  }
  console.log(`committed: the bundle is on the "${result.track}" track as ${result.status === "draft" ? "a DRAFT release" : "a release"}.`);
  if (result.status === "draft") console.log("Play Console: open the track, review the draft release and press the rollout button; testers get nothing before that.");
  if (result.heldForReview) console.log("Play kept the change back from review: send it from Play Console > Publishing overview.");
};

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`play-upload: ${e instanceof PlayError ? e.message : e?.message ?? e}`);
    process.exit(1);
  });
}

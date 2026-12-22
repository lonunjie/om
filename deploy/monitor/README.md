# Run an outside monitor for OM releases

OM needs people who are **not OM** to watch its releases, so that a stolen or misused release key cannot be used quietly. You need a
GitHub account, `git`, Node 24 and the GitHub CLI `gh`. Setting up takes a few minutes; after that it runs by itself, free.

## Who counts

Someone with no access to OM's release keys, repository or accounts, and not under the control of the person who holds them: a partner
organization, a university group, an independent security person. A monitor run by OM or its maintainer is a useful alarm but does not
count. Two monitors count only if two different parties run them.

## Set up

```bash
git clone https://github.com/lonunjie/om && cd om
node apps/web/build/release-monitor.mjs init ../om-monitor
```

It makes a folder for your own repository, your signing keys beside it, and prints the three commands that publish it. Read
[`release-monitor.mjs`](../../apps/web/build/release-monitor.mjs) first: you are vouching with your own key for what it checks. It uses
Node only and downloads no packages. Your job is pinned to the commit you cloned; OM cannot change what it runs.

Then open an issue on [OM's repository](https://github.com/lonunjie/om/issues) with your repository's address, to be listed in
[`monitors.json`](monitors.json).

## What it does every six hours

- Checks that OM's release logs chain to OM's release roots and that no line you have seen was changed or removed.
- Checks that Sigstore's public log only grew since your last run, and that each release is in it.
- Looks for anything else on the public log signed by an OM release key.
- Signs one observation per new release with your keys (Ed25519 and ML-DSA-65) into `state/observations.jsonl`.

A failed run means an alarm, or that it could not check; GitHub emails you. Read the run's log: `ALARM:` lines are real findings to
publish (open an issue on OM, and tell others). One honest cause of "signed something that is not in OM's release logs" is that someone
republished another file OM signed with the same key, such as a release manifest, so look at the entry before concluding.

## What it does not prove

It does not say a release is safe or free of bugs, only that it was published openly and unchanged. A stolen key used **without**
publishing to the public log is not seen here; only a client that refuses unpublished releases stops that, and OM's apps do not check
yet. The key search uses the public log's search index, which Sigstore offers on a best-effort basis. It follows Rekor's v1 log.

## The observation

One JSON object per line: `type`, `distribution` (`om-web` or `om-relay`), `version`, `commit`, `releaseDigest` (sha256 of the release
manifest), `sha256sumsDigest`, `logId`, `logIndex`, `checkpoint`, `observedAt`, `signatures`. Each signature is over
`om.release-observation/0\n` followed by the canonical JSON of the object without `signatures`; both algorithms must verify. The format
is version 0 and not frozen.

## OM's own alarm

[`om-own-alarm.yml`](om-own-alarm.yml) runs the same check, unsigned, from OM's repository. It runs once copied to
`.github/workflows/release-monitor.yml`. It is an early warning only and is never listed as a monitor.

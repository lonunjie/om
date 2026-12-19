# R13 identity drafts: OM in the SeedLife (lonunjie) family

**Status: drafts, 2026-12-19.** Not a frozen mark. These are new candidates beside the R11C/R12 shortlist, made at the
operator's request so OM's mark shares the geometry of SeedLife's mark. The rules in
[`OM_IDENTITY_AND_APP_ICON.md`](../../../specs/OM_IDENTITY_AND_APP_ICON.md) apply: silhouette before colour, no container
baked into the core mark, no use of the sacred ॐ symbol. The human, device and similarity checks in
[`IDENTITY_VALIDATION_AND_FREEZE_GATES.md`](../../../specs/IDENTITY_VALIDATION_AND_FREEZE_GATES.md) belong to the stability
phase (ADR-0347); they are not a reason to hold OM back during construction.

## Shared geometry

SeedLife's mark (documented in `BRAND.md` in the `lonunjie/lonunjie.org` repository) is a ring of outer radius 5, inner
radius 3 and width 2 (Fibonacci 5 : 3 : 2, close to the golden ratio), cut open by a wedge of arccos(−1/3) ≈ 109.47°, the
bond angle of a carbon atom joined to four others, and turned to read as a C for carbon. Every draft here uses that ring and
that angle (or its complement, arccos(1/3) ≈ 70.53°) on a 1200-unit canvas centred at (600, 600). All core marks are one
colour (`currentColor`).

## The drafts

| File | Idea | Meaning |
|---|---|---|
| [`a-seed.svg`](a-seed.svg) | SeedLife's C exactly, holding a solid seed of radius 2 | "Protect life. Seed it." Your message is held safe like a seed, yet the ring stays open: no walled garden, nobody locks you in. The closest family tie to SeedLife. |
| [`b-two-equals.svg`](b-two-equals.svg) | One 5 : 3 : 2 ring cut at top and bottom; each half spans the carbon angle | Two people, equal, facing each other, with nobody in the middle: no operator, "0M, zero total control". Together the halves still make the O. |
| [`c-zero-m-wordmark.svg`](c-zero-m-wordmark.svg) | The full ring as the O (read as 0) beside an M of the same stroke, its middle opening at arccos(1/3) | A wordmark for "OM" and "0M". For headers and share cards, not for a square icon. |
| [`d-facing.svg`](d-facing.svg) | SeedLife's C with a smaller C (radii 2 and 1, the next Fibonacci steps) turned to face it | A conversation inside one world, growing outward like a Fibonacci spiral. The most expressive, and the weakest at 16 px. |

[`r13-contact-sheet.png`](r13-contact-sheet.png) shows each draft large, at 32 px and at 16 px, in light and dark.

## Recommendation

**A, Seed.** It stays clear at 16 px, keeps SeedLife's C unchanged so the family link is obvious, and carries SeedLife's
motto. B carries OM's operatorless promise most directly and is the strongest alternative; it reads as "( )" at tiny sizes.

[`a-seed-app-icon-512.png`](a-seed-app-icon-512.png) is an app-icon presentation of A (white mark inside the inner 80 %
on OM's current dark slate, #1f2937), sized for uses such as the Cloudflare sign-in client's logo. It is a presentation
layer, not the core mark.

## Known risks

- A: a C around a dot can recall a copyright sign or a target at a glance; the open side is what tells it apart.
- B: thick brackets can read as code or "loading" arcs.
- C: geometric "OM" letterforms are a crowded category.
- D: the inner C fills in below about 24 px.

# R13 identity drafts: OM in the SeedLife (lonunjie) family

**Status: drafts, 2026-12-19. Operator's choice (2026-12-20): **E4 Fresnel, in black and white, is OM's base mark** (see section 10 of the identity spec). The other drafts are kept for the record.** Not a frozen mark. These are new candidates beside the R11C/R12 shortlist, made at the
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

## Uncut ring (operator direction, 2026-12-19)

The operator's direction: keep SeedLife's ring but **uncut**. The cut stands for carbon, which is SeedLife's; OM is about
communication. An **inner circle** is the communicator and the **outer ring** is communication radiating outward, like
an antenna. The ratios need a real basis. Each draft below states its basis and how solid it is. Core marks are one colour.

| File | Disc : ring inner : outer | Basis | How solid |
|---|---|---|---|
| [`e1-wave-1-3-5.svg`](e1-wave-1-3-5.svg) | 1 : 3 : 5 | A snapshot of a circular wave leaving the centre: the shapes are exactly where cos(2πr/λ) is positive, out to 5λ/4 (the central crest and the first full crest). The ring is SeedLife's 5 : 3 ring unchanged. | Exact physics, simplest possible picture of a radiating source. |
| [`e2-fibonacci-2-3-5.svg`](e2-fibonacci-2-3-5.svg) | 2 : 3 : 5 | Consecutive Fibonacci radii; SeedLife's ring with draft A's seed. | Exact maths; the family tie, not communication. |
| [`e3-golden.svg`](e3-golden.svg) | 1/φ² : 1/φ : 1 | Each radius is the next divided by φ; disc radius equals ring width. | Exact maths; not specific to communication. |
| [`e4-fresnel.svg`](e4-fresnel.svg) | 1 : √2 : √3 | The first three Fresnel zones of a wave (radii grow as √n): the pattern of a Fresnel zone plate, and the zones radio engineers keep clear on a link. | Real radio physics; the thin ring is the weakest at 16 px. |

Colours ([`r13-uncut-contact-sheet.png`](r13-uncut-contact-sheet.png) shows every geometry in each, on white and on
#0F172A, at 32 and 16 px, and as a white mark on a gradient app-icon square). Every colour has at least 3 : 1 contrast
against its background (WCAG non-text contrast):

| Palette | On light | On dark | Meaning |
|---|---|---|---|
| Calm | #0067C5 (5.6 : 1) | #68B4FF (8.1 : 1) | OM Calm, the app's own accent today |
| Signal | disc #E8590C (3.6 : 1), ring #0067C5 | disc #FF8A5B (7.7 : 1), ring #68B4FF | a warm person, a cool signal going out |
| Aurora | gradient #0891B2 to #7C3AED (3.7 and 5.7 : 1) | #22D3EE to #A78BFA (9.9 and 6.6 : 1) | lively; reads well as an app-icon background |

The recommended geometry is also drawn in each palette with light and dark built in:
[`e1-wave-1-3-5-signal.svg`](e1-wave-1-3-5-signal.svg), [`e1-wave-1-3-5-calm.svg`](e1-wave-1-3-5-calm.svg),
[`e1-wave-1-3-5-aurora.svg`](e1-wave-1-3-5-aurora.svg).

**Recommendation: Wave 1 : 3 : 5 in Signal colours.** It keeps SeedLife's ring exactly, its basis is a real radiating
wave, and the small disc reads as a source sending outward rather than a target. Signal gives the communicator and the
wave their own colours, and both survive 16 px.

Risk for every uncut draft: concentric circles are a crowded category (targets, record buttons, radio and "broadcast"
icons). The similarity check in the freeze gates matters more here than for the cut drafts.

## Colour samples for the chosen Fresnel mark (2026-12-20)

Operator direction: the inner circle in OM blue; the ring a radial gradient from its inner to its outer edge, reading as
an expanding wave. [`r13-fresnel-gradients-contact-sheet.png`](r13-fresnel-gradients-contact-sheet.png) shows each on
white and on #0F172A, at 32 and 16 px. Ring colours are computed in OKLCH (a perceptually even colour space) with at
least 3 : 1 contrast on their background; the dark versions use brighter steps of the same hues.

| File | Gradient (inner to outer) | Basis |
|---|---|---|
| [`f-fresnel-ripple.svg`](f-fresnel-ripple.svg) | OM blue to cyan | a wave fading as it spreads (intensity falls with distance) |
| [`f-fresnel-aurora.svg`](f-fresnel-aurora.svg) | green to violet | the aurora's oxygen 557.7 nm and nitrogen 427.8 nm emission lines |
| [`f-fresnel-redshift.svg`](f-fresnel-redshift.svg) | blue through magenta to red | waves stretching as they travel (Doppler and cosmological redshift) |
| [`f-fresnel-sweep.svg`](f-fresnel-sweep.svg) | blue to violet at even lightness | an even hue step in OKLCH |

The sheet also tries two other centre colours with the aurora ring: ultramarine and teal.

**Recommendation: Ripple.** It continues OM blue outward instead of fighting it, stays clean at 16 px, and works on both
backgrounds. Redshift is the most striking but sits close to the blue-to-pink gradients other messaging apps already use.

**About OM blue (#0067C5):** it is a good, accessible blue (5.6 : 1 on white, fine for text), but it is almost exactly
LinkedIn's blue (#0A66C2 as published; the two differ by 0.5 in OKLab ×100, which no one can see), and it sits in the
crowded messaging blue range near Facebook, Messenger, Signal and Apple's system blue (8 to 11 apart). Brand values for
other apps are as commonly published, not re-checked here.

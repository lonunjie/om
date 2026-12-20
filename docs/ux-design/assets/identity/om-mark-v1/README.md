# OM mark, version 1 (chosen 2026-12-20)

The operator's chosen mark and colours. Rules are in section 11 of
[`OM_IDENTITY_AND_APP_ICON.md`](../../../specs/OM_IDENTITY_AND_APP_ICON.md). Not frozen: the freeze gates still apply in
the stability phase (ADR-0347).

| File | Use |
|---|---|
| [`om-mark.svg`](om-mark.svg) | the base mark, one colour (`currentColor`); black and white is the reference form |
| [`om-mark-color.svg`](om-mark-color.svg) | colour mark that follows the viewer's light or dark setting |
| [`om-mark-color-light.svg`](om-mark-color-light.svg), [`om-mark-color-dark.svg`](om-mark-color-dark.svg) | fixed light-background and dark-background colours |
| [`om-logo-512.png`](om-logo-512.png) | 512 × 512 PNG, transparent background, light colours (for the Cloudflare sign-in client's logo) |
| [`om-mark-preview.png`](om-mark-preview.png) | the mark on white and on #0F172A at full size, 32 px and 16 px, and in black and white |

## Geometry

A solid circle (the person communicating) and one ring (communication going out). Radii 1 : √2 : √3 (circle : ring
inner edge : ring outer edge), the first three Fresnel zones of a wave. On a 1200 canvas centred at (600, 600): circle
288.68, ring 408.25 to 500.

## Colours

New OM blue (ultramarine), set in OKLCH (a perceptually even colour space):

| | Light backgrounds | Dark backgrounds |
|---|---|---|
| OM blue (centre circle and ring start) | **#2853F9** (oklch 0.531 0.25 266), 5.7 : 1 on white | **#7AA1FF** (oklch 0.72 0.14 266), 7.1 : 1 on #0F172A |
| Ring, inner to outer ("Even sweep") | #2853F9, #5147F7, #6B3CF2, #7F30E8, #9124DA | #7AA1FF, #8D9BFF, #9E94FF, #AF8CFE, #C181FE |

The sweep keeps lightness constant and turns the hue evenly from 266° (ultramarine) to 306° (violet). Every ring colour
has at least 5.6 : 1 contrast on white and 6.6 : 1 on #0F172A. The new blue is the brand value; the app's interface
colours are not changed by this decision.

## How it was decided (2026-12-19 and 20)

1. **R13 cut drafts** (`../r13-lonunjie-family/`, drafts A to D): SeedLife's cut ring in four forms. The operator chose
   instead to keep SeedLife's ring **uncut**: the cut stands for carbon, which is SeedLife's; OM is about communication.
   An inner circle is the communicator; the ring is communication radiating outward, like an antenna.
2. **Uncut ratios** (E1 wave 1 : 3 : 5, E2 Fibonacci 2 : 3 : 5, E3 golden, E4 Fresnel 1 : √2 : √3). The operator chose
   **E4 Fresnel**, and the **black-and-white form as the base mark**; colours may change later.
3. **Colour direction:** the centre in OM blue; the ring a radial gradient from its inner to its outer edge, reading as an
   expanding wave. Samples: Ripple (blue to cyan), Aurora (oxygen green to nitrogen violet), Redshift (blue to red),
   Even sweep (blue to violet at even lightness).
4. **OM blue check:** the old OM blue #0067C5 was almost exactly LinkedIn's #0A66C2 and sat among other messengers'
   blues. The operator chose to move to **ultramarine**.
5. **Ring:** the operator chose **Even sweep**, because the circle and the start of the ring share one colour, so the
   ring of communication visibly comes from the communicator. In the operator's words: "it starts from you but gets
   corrupted along the way. that's just what it is." That became a lasting rule (identity spec section 11).

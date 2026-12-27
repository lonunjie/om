# ADR-0406 — Pictures: HEIC where the browser can decode it, and smaller photos sent

- **Status:** Accepted by operator request (Majal, 2026-12-27: support HEIC, WebP and AVIF; limit or shrink very large pictures).
- **Date:** 2026-12-27
- **Builds on:** [ADR-0357](ADR-0357-optional-profile-photo-sent-only-to-contacts-in-session.md) (profile photo), [ADR-0399](ADR-0399-sending-gifs.md) (sending GIFs).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `ux_accessibility_personalization`; the
  summaries of `client_endpoint_distribution`, `discovery_first_contact` and `relay_reachability`.

## Decision

1. **Read what the browser reads.** JPEG, PNG, WebP, AVIF and GIF are decoded by the browser itself.
2. **HEIC without a bundled codec.** Where the browser cannot open a HEIC file, OM reads the HEIF container itself and hands the
   HEVC pictures inside to the platform's own video decoder (WebCodecs). OM ships no HEVC code, so it takes on no codec licence.
   Where the platform has no HEVC decoder, the person is told plainly that this browser cannot open HEIC and what to do.
3. **Smaller photos by default when sending.** A JPEG or HEIC photo is re-encoded to at most 2560 px on the long side (WebP, else
   JPEG), which also removes camera metadata such as the place it was taken. A PNG, WebP or AVIF is re-encoded only when it is
   over 1 MB or over 2560 px and the result is smaller. GIFs and animated pictures are sent as they are.
4. **The person decides.** "Send in full quality" sends the original file, with its metadata, and says so.
5. **Profile photo.** Accepts up to 60 MB; it is cropped and shrunk on the device before anything is shared, as before.

## Consequences

- Sending is faster and cheaper on the free Cloudflare account, and a shared photo no longer says where it was taken unless the
  person asks for full quality.
- HEIC decoding through WebCodecs is tested for its parsing only; decoding needs a real device with an HEVC decoder.

## Where did authority go

Nowhere. Decoding and re-encoding happen on the device; no new party, key or permission.

# ADR-0471 — Agent access may have no end date

- **Status:** Accepted by the operator (2027-01-02: "allow unlimited with a warning and colors that say this is
  dangerous"). No release and no security claim.
- **Date:** 2027-01-02
- **Class:** behaviour, Core and reference client. No change to the wire or to any stored shape.
- **Amends:** [ADR-0427](ADR-0427-building-the-agent-connection.md) point 6, "an end date (at most 366 days)", and
  [ADR-0421](ADR-0421-a-persons-own-agent-and-what-others-are-told.md) section 1, "It has an expiry".
- **Design sources read:** ADR-0421 section 1, ADR-0427, and the reading list of the design gate for `flows/agent.rs`.

## Decision

1. The person may connect their agent with no end date, as one choice beside the dated ones. The dated ones stay the
   default.
2. Choosing it shows what it means in the danger colours with a warning sign, and asks for a second tap before it
   connects. While such a connection lasts, the screen keeps saying that it has no end date, in the same colours.
3. On the wire and in storage it is the one end `253402214400000` ms (the last day of the year 9999). Core accepts
   that value or an end within 366 days, and nothing else.
4. Everything else that ends access still does: disconnecting, removing it from another of the person's devices, and
   losing the device's standing.

## Limits

- A forgotten connection is never shut off by time. The person takes that risk after reading the warning.
- An app version from before this record refuses the connection request, and shows a far-future date for a grant it
  receives.

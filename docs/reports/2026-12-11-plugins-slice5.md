# Plugins slice 5: account actions bound to the confirmed action, plugins as their own `local_component` service

Date: 2026-12-11. Scope: `plugins` (ADR-0259), slice 5 of [`2026-11-23-plugins-build-plan.md`](2026-11-23-plugins-build-plan.md). Decision: [`ADR-0287`](../../decisions/ADR-0287-plugin-account-actions-and-local-components.md). Engineering only; off in every release (ADR-0268). Nothing here is independent review.

**Done when** (plan): "A plugin can never produce an account-authored event without confirmation." It holds for both ways a plugin reaches a conversation, and for reactions as well as sends.

## What was built

- `om_core::plugin_host`: the host no longer takes a boolean as consent. `confirm` records the ADR-0266 rule 8 `confirmation_binding` only when the destination and content its own prompt showed equal the call's bytes; `perform` recomputes the binding from the action it is about to do and consumes it. Confirmations end with the invocation and on termination, at most 16 are outstanding, and the inputs are held to the wire maxima. `conversation.set_reaction` needs the same confirmation. `check_tainted_egress` is shared with the component path.
- `om_core::plugin_component` (`scope-engines`): a control-device-only `local_component` registry with a non-suppressible notice, revocation from any device, no reuse of installation, ServiceID or endpoint, and a bound of 64. `author` accepts only events naming the component's own ServicePrincipal, applies taint, runs the receivers' `validate_service_event`, and only then asks the vault to sign under the per-plugin purpose label; the plugin never sees the credential. `fire` reuses the services automation rule (scope, hop limit, rate budget).
- `om-wasm` and `@om/core-wasm`: `confirm` and `perform` replace `sendMessage`. The plugin-frame broker builds the exact action and passes what the host's own prompt showed; the engineering harness prompt confirms nothing.

## Evidence

| Check | Result |
|---|---|
| `crates/om-core/tests/plugin_component.rs` (19 tests) | Pass. Includes the binding against the Python vectors P09, P23 (match) and N108 (mismatch). |
| `crates/om-core/tests/plugin_adversarial.rs` | Pass, with new hostile cases H19 replayed confirmation, H20 content swapped, H21 destination swapped, H22 prompt showed other content, H23 reaction without confirmation. |
| `packages/om-core-wasm/src/plugins.test.ts` | Pass against the scope engine build, same H19 to H23 cases. |
| clippy (`-D warnings`, with and without `scope-engines`) | Clean. |

## Not done here

The Connected services entry and the creation notice screen belong to slice 6 (host-owned UI). Delivering the notice to other devices uses the account-state sync that device links use and is not wired in the engineering host. The vault signer is a trait; the PWA DeviceVault implementation of it is slice 6 work.

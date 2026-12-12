# room-scope-wire

Wire freeze check for ADR-0307: `ConversationEvent` kinds 19 (`scope.control_head`) and 20 (`scope.installation`), which
carry a Room's service and bridge control heads and installation records inside the Room (ADR-0303). Not product code.

```sh
python3 verification/prototypes/room-scope-wire/run.py            # codecs and both CDDL tools, under a minute
python3 verification/prototypes/room-scope-wire/run.py --no-cddl  # codecs only
python3 verification/prototypes/room-scope-wire/run.py --update   # rewrite the committed vectors
```

Needs the V-005 Rust codec built in release mode (`../v005-encoding/rust`), node, and the two CDDL tools under
`../v005-encoding/.tools` (see that README). Committed vectors: [`room-scope-wire-vectors.json.gz`](../../vectors/room-scope-wire-vectors.json.gz).
The product codec replays them in `crates/om-codec/tests/room_scope_vectors.rs`.

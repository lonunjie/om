// SPDX-License-Identifier: MPL-2.0
//! Same-Wi-Fi delivery (`local_delivery`, ADR-0158, ADR-0336, ADR-0339) as typed JSON commands: the bounded transfer
//! reducers, the `om-lan-v1` frame codec, the sealed signal, the LAN key fetch, message envelopes and typing hints.
//! Built with the `local-delivery` feature, which both release modules carry (ADR-0343) and `scope-engines` includes.
//! Every decision is Core's; the per-contact same-Wi-Fi choice is off until the person turns it on.

use om_core::lan_transfer::{Chunk, Receiver, Sender, TransferError};
use om_core::typing::{TypingReceiver, TypingSender};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// Upper bound per handle kind; a host that needs more closes one first.
const MAX_HANDLES: usize = 64;

/// Per-profile transfer and typing state. Volatile: nothing here outlives the instance.
#[derive(Default)]
pub struct Handles {
    senders: BTreeMap<String, (Sender, bool)>,
    receivers: BTreeMap<String, Receiver>,
    typing: BTreeMap<String, (TypingSender, TypingReceiver)>,
}

fn refused(r: &str) -> Value {
    json!({ "refused": r })
}

fn done() -> Value {
    json!({ "done": true })
}

pub(super) fn hex_n<const N: usize>(s: &str) -> Option<[u8; N]> {
    if s.len() != N * 2 {
        return None;
    }
    let mut out = [0u8; N];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}

pub(super) fn hex_vec(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len() / 2)
        .map(|i| u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok())
        .collect()
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum TransferOp {
    SenderOpen {
        blob_id: String,
        digest: String,
        total: u64,
    },
    ReceiverOpen {
        total: u64,
        restored_offset: Option<u64>,
    },
    Close,
    ResumeFrom {
        receiver_offset: u64,
    },
    NextChunk,
    TransportAck {
        up_to: u64,
    },
    Receipt {
        authenticated: bool,
        blob_id: String,
        digest: String,
        length: u64,
    },
    Accept {
        offset: u64,
        len: usize,
    },
    View,
}

fn transfer_err(e: &TransferError) -> &'static str {
    match e {
        TransferError::BadAck => "bad_ack",
        TransferError::ReceiptMismatch => "receipt_mismatch",
        TransferError::ReceiptNotAuthenticated => "receipt_not_authenticated",
        TransferError::BadChunk => "bad_chunk",
        TransferError::Overrun => "overrun",
    }
}

/// `side` is "sender" or "receiver"; a handle names one object of that side.
pub fn lan_transfer_do(h: &mut Handles, side: &str, handle: &str, op: TransferOp) -> Value {
    let bad = || refused("malformed");
    let sender = side == "sender";
    if !sender && side != "receiver" {
        return bad();
    }
    match op {
        TransferOp::SenderOpen {
            blob_id,
            digest,
            total,
        } => {
            let (true, Some(b), Some(d)) = (sender, hex_n::<32>(&blob_id), hex_n::<32>(&digest))
            else {
                return bad();
            };
            if !h.senders.contains_key(handle) && h.senders.len() >= MAX_HANDLES {
                return refused("too_many_handles");
            }
            h.senders
                .insert(handle.to_string(), (Sender::new(b, d, total), false));
            done()
        }
        TransferOp::ReceiverOpen {
            total,
            restored_offset,
        } => {
            if sender {
                return bad();
            }
            if !h.receivers.contains_key(handle) && h.receivers.len() >= MAX_HANDLES {
                return refused("too_many_handles");
            }
            let r = match restored_offset {
                Some(o) => Receiver::restore(total, o),
                None => Receiver::new(total),
            };
            h.receivers.insert(handle.to_string(), r);
            done()
        }
        TransferOp::Close => {
            json!({ "done": if sender { h.senders.remove(handle).is_some() } else { h.receivers.remove(handle).is_some() } })
        }
        op if sender => {
            let Some((s, paused)) = h.senders.get_mut(handle) else {
                return refused("unknown_handle");
            };
            match op {
                TransferOp::ResumeFrom { receiver_offset } => {
                    match s.resume_from(receiver_offset) {
                        Ok(()) => done(),
                        Err(e) => refused(transfer_err(&e)),
                    }
                }
                TransferOp::NextChunk => match s.next_chunk(paused) {
                    Some(Chunk { offset, len }) => {
                        json!({ "chunk": { "offset": offset, "len": len }, "paused": *paused })
                    }
                    None => json!({ "chunk": null, "paused": *paused }),
                },
                TransferOp::TransportAck { up_to } => match s.transport_ack(up_to) {
                    Ok(()) => done(),
                    Err(e) => refused(transfer_err(&e)),
                },
                TransferOp::Receipt {
                    authenticated,
                    blob_id,
                    digest,
                    length,
                } => {
                    let (Some(b), Some(d)) = (hex_n::<32>(&blob_id), hex_n::<32>(&digest)) else {
                        return bad();
                    };
                    match s.receipt(authenticated, &b, &d, length) {
                        Ok(()) => done(),
                        Err(e) => refused(transfer_err(&e)),
                    }
                }
                TransferOp::View => {
                    json!({ "inFlight": s.in_flight(), "confirmed": s.is_confirmed(), "paused": *paused })
                }
                _ => bad(),
            }
        }
        op => {
            let Some(r) = h.receivers.get_mut(handle) else {
                return refused("unknown_handle");
            };
            match op {
                TransferOp::Accept { offset, len } => match r.accept(&Chunk { offset, len }) {
                    Ok(()) => {
                        json!({ "acknowledged": r.acknowledged(), "complete": r.is_complete() })
                    }
                    Err(e) => refused(transfer_err(&e)),
                },
                TransferOp::View => {
                    json!({ "acknowledged": r.acknowledged(), "complete": r.is_complete() })
                }
                _ => bad(),
            }
        }
    }
}

use om_core::lan_frame::{Frame, encode_frame};

fn hex_out(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum FrameIn {
    Begin {
        transfer_id: String,
        object_kind: u64,
        total_bytes: u64,
        sha256: String,
    },
    Chunk {
        transfer_id: String,
        offset: u64,
        bytes: String,
    },
    End {
        transfer_id: String,
    },
    Ack {
        transfer_id: String,
        offset: u64,
    },
    Error {
        id: String,
        code: u64,
    },
    Receipt {
        transfer_id: String,
        tag: String,
    },
    FetchAsyncKey {
        request_id: String,
        device_id: String,
        profile: u64,
        capability: String,
    },
    FetchBlob {
        request_id: String,
        capability: String,
        blob_id: String,
        ciphertext_digest: String,
    },
}

/// Canonical `LanFrameV1` bytes (hex) for one transfer frame; the codec refuses an out-of-range value on the way back in.
pub fn lan_frame_encode(f: FrameIn) -> Value {
    let id = |s: &str| hex_n::<16>(s);
    let frame = match f {
        FrameIn::Begin {
            transfer_id,
            object_kind,
            total_bytes,
            sha256,
        } => {
            let (Some(t), Some(d)) = (id(&transfer_id), hex_n::<32>(&sha256)) else {
                return refused("malformed");
            };
            Frame::Begin {
                transfer_id: t,
                object_kind,
                total_bytes,
                sha256: d,
            }
        }
        FrameIn::Chunk {
            transfer_id,
            offset,
            bytes,
        } => {
            let (Some(t), Some(b)) = (id(&transfer_id), hex_vec(&bytes)) else {
                return refused("malformed");
            };
            Frame::Chunk {
                transfer_id: t,
                offset,
                bytes: b,
            }
        }
        FrameIn::FetchAsyncKey {
            request_id,
            device_id,
            profile,
            capability,
        } => {
            let (Some(r), Some(d), Some(c)) =
                (id(&request_id), id(&device_id), hex_vec(&capability))
            else {
                return refused("malformed");
            };
            Frame::FetchAsyncKey {
                request_id: r,
                device_id: d,
                profile,
                capability: c,
            }
        }
        FrameIn::FetchBlob {
            request_id,
            capability,
            blob_id,
            ciphertext_digest,
        } => {
            let (Some(r), Some(c), Some(b), Some(d)) = (
                id(&request_id),
                hex_vec(&capability),
                hex_n::<32>(&blob_id),
                hex_n::<32>(&ciphertext_digest),
            ) else {
                return refused("malformed");
            };
            Frame::FetchBlob {
                request_id: r,
                capability: c,
                blob_id: b,
                ciphertext_digest: d,
            }
        }
        FrameIn::End { transfer_id } => {
            let Some(t) = id(&transfer_id) else {
                return refused("malformed");
            };
            Frame::End { transfer_id: t }
        }
        FrameIn::Ack {
            transfer_id,
            offset,
        } => {
            let Some(t) = id(&transfer_id) else {
                return refused("malformed");
            };
            Frame::Ack {
                transfer_id: t,
                offset,
            }
        }
        FrameIn::Error { id: i, code } => {
            let Some(t) = id(&i) else {
                return refused("malformed");
            };
            Frame::Error { id: t, code }
        }
        FrameIn::Receipt { transfer_id, tag } => {
            let (Some(t), Some(g)) = (id(&transfer_id), hex_n::<32>(&tag)) else {
                return refused("malformed");
            };
            Frame::Receipt {
                transfer_id: t,
                tag: g,
            }
        }
    };
    match encode_frame(&frame) {
        Some(b) if om_core::lan_frame::decode(&b).is_ok() => json!({ "frame": hex_out(&b) }),
        _ => refused("value_range"),
    }
}

/// One channel message to a typed frame, or the codec's stable refusal class.
/// The signalling kind and 16-byte session id of a seal request, or `None` when either is malformed.
pub fn lan_signal_args(
    kind: &str,
    session_id: &str,
) -> Option<(om_core::crypto::lan_signal::Kind, [u8; 16])> {
    use om_core::crypto::lan_signal::Kind;
    let kind = match kind {
        "offer" => Kind::Offer,
        "answer" => Kind::Answer,
        _ => return None,
    };
    Some((kind, hex_vec(session_id)?.try_into().ok()?))
}

pub fn lan_hex(b: &[u8]) -> String {
    hex_out(b)
}

pub fn lan_bytes(hex: &str) -> Option<Vec<u8>> {
    hex_vec(hex)
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum LanAsyncKeyOp {
    Issue {
        expires_at: u64,
    },
    Handle {
        bytes: String,
    },
    Retire,
    /// The requester's fetch frame for a capability the peer issued (ADR-0312).
    Request {
        capability: String,
    },
    /// Opens the sealed reply to one of this device's requests and returns the verified bundle.
    Open {
        request_id: String,
        sealed_bundle: String,
    },
    /// Issues a capability and sends it to the contact inside the relationship (ADR-0321). Answers `{sent, step}`.
    Grant {
        expires_at: u64,
    },
    /// The fetch frame for a grant the contact sent; Core picks and uses up the grant (ADR-0321 rule 4).
    RequestHeld,
    /// Whether this device has no session with the contact, so a held grant is worth using (ADR-0323 rule 3).
    /// Answers `{needsSession}`.
    NeedsSession,
    /// Opens and verifies the reply, then starts the session from it when there is none (ADR-0321 rule 5). Answers
    /// `{started, step}`.
    OpenSession {
        request_id: String,
        sealed_bundle: String,
    },
}

pub fn lan_async_key<R: super::RngCore + super::CryptoRng>(
    core: &mut om_core::Core<R>,
    ctx: &super::ProfileExecutionContext,
    conversation_id: &str,
    op: LanAsyncKeyOp,
) -> Result<Value, super::CoreError> {
    use om_core::lan_async_key::Reply;

    Ok(match op {
        LanAsyncKeyOp::Issue { expires_at } => {
            match core.lan_async_key_issue(ctx, conversation_id, expires_at)? {
                Some(capability) => json!({ "capability": hex_out(&capability) }),
                None => refused("unavailable"),
            }
        }
        LanAsyncKeyOp::Handle { bytes } => {
            let Some(bytes) = lan_bytes(&bytes) else {
                return Ok(refused("malformed"));
            };
            let frame = match om_core::lan_frame::decode(&bytes) {
                Ok(frame) => frame,
                Err(error) => return Ok(refused(error)),
            };
            match core.lan_async_key_handle(ctx, conversation_id, &frame) {
                Some(Reply::Bundle {
                    request_id,
                    sealed_bundle,
                }) => {
                    json!({ "kind": "bundle", "requestId": hex_out(&request_id), "sealedBundle": hex_out(&sealed_bundle) })
                }
                Some(Reply::Error(frame)) => match encode_frame(&frame) {
                    Some(bytes) => json!({ "kind": "error", "frame": hex_out(&bytes) }),
                    None => refused("value_range"),
                },
                None => json!({ "kind": "ignored" }),
            }
        }
        LanAsyncKeyOp::Retire => {
            core.lan_async_key_retire(ctx, conversation_id)?;
            json!({ "done": true })
        }
        LanAsyncKeyOp::Request { capability } => {
            let Some(capability) = lan_bytes(&capability) else {
                return Ok(refused("malformed"));
            };
            match core.lan_async_key_request(ctx, conversation_id, &capability)? {
                Some(frame) => match (&frame, encode_frame(&frame)) {
                    (om_core::lan_frame::Frame::FetchAsyncKey { request_id, .. }, Some(bytes)) => {
                        json!({ "requestId": hex_out(request_id), "frame": hex_out(&bytes) })
                    }
                    _ => refused("value_range"),
                },
                None => refused("unavailable"),
            }
        }
        LanAsyncKeyOp::Open {
            request_id,
            sealed_bundle,
        } => {
            let (Some(request_id), Some(sealed)) =
                (lan_bytes(&request_id), lan_bytes(&sealed_bundle))
            else {
                return Ok(refused("malformed"));
            };
            let Ok(request_id) = <[u8; 16]>::try_from(request_id.as_slice()) else {
                return Ok(refused("malformed"));
            };
            match core.lan_async_key_open(ctx, conversation_id, &request_id, &sealed) {
                Some(bundle) => json!({ "bundle": hex_out(&bundle) }),
                None => refused("unavailable"),
            }
        }
        LanAsyncKeyOp::Grant { expires_at } => {
            match core.lan_async_key_grant(ctx, conversation_id, expires_at)? {
                Some((sent, step)) => json!({ "sent": sent, "step": step }),
                None => refused("unavailable"),
            }
        }
        LanAsyncKeyOp::RequestHeld => {
            match core.lan_async_key_request_held(ctx, conversation_id)? {
                Some(frame) => match (&frame, encode_frame(&frame)) {
                    (om_core::lan_frame::Frame::FetchAsyncKey { request_id, .. }, Some(bytes)) => {
                        json!({ "requestId": hex_out(request_id), "frame": hex_out(&bytes) })
                    }
                    _ => refused("value_range"),
                },
                None => refused("unavailable"),
            }
        }
        LanAsyncKeyOp::NeedsSession => {
            json!({ "needsSession": core.lan_async_key_needs_session(ctx, conversation_id)? })
        }
        LanAsyncKeyOp::OpenSession {
            request_id,
            sealed_bundle,
        } => {
            let (Some(request_id), Some(sealed)) =
                (lan_bytes(&request_id), lan_bytes(&sealed_bundle))
            else {
                return Ok(refused("malformed"));
            };
            let Ok(request_id) = <[u8; 16]>::try_from(request_id.as_slice()) else {
                return Ok(refused("malformed"));
            };
            match core.lan_async_key_open_session(ctx, conversation_id, &request_id, &sealed)? {
                Some((started, step)) => json!({ "started": started, "step": step }),
                None => refused("unavailable"),
            }
        }
    })
}

/// ADR-0336: 1:1 message envelopes over an open same-Wi-Fi channel.
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum LanDeliveryOp {
    /// The sealed envelopes waiting for the contact's current device. Answers `{envelopes: [{id, bytes}]}`.
    Outbound,
    /// One envelope that arrived on the channel. Answers `{taken, step}`, or `{refused: "unavailable"}` when the choice is off.
    Inbound { bytes: String },
}

pub fn lan_delivery<R: super::RngCore + super::CryptoRng>(
    core: &mut om_core::Core<R>,
    ctx: &super::ProfileExecutionContext,
    conversation_id: &str,
    op: LanDeliveryOp,
) -> Result<Value, super::CoreError> {
    Ok(match op {
        LanDeliveryOp::Outbound => {
            let out: Vec<Value> = core
                .lan_delivery_outbound(ctx, conversation_id)?
                .into_iter()
                .map(|(id, bytes)| json!({ "id": id, "bytes": hex_out(&bytes) }))
                .collect();
            json!({ "envelopes": out })
        }
        LanDeliveryOp::Inbound { bytes } => {
            let Some(bytes) = lan_bytes(&bytes) else {
                return Ok(refused("malformed"));
            };
            match core.lan_delivery_inbound(ctx, conversation_id, &bytes)? {
                Some((taken, step)) => json!({ "taken": taken, "step": step }),
                None => refused("unavailable"),
            }
        }
    })
}

fn signal_refusal(e: om_core::crypto::lan_signal::SignalError) -> &'static str {
    use om_core::crypto::lan_signal::SignalError::*;
    match e {
        Malformed => "malformed",
        Epoch => "epoch",
        Replay => "replay",
        Decrypt => "decrypt",
        Payload => "payload",
        NoSeed => "no_seed",
    }
}

pub fn lan_signal_sealed(r: Result<Vec<u8>, om_core::crypto::lan_signal::SignalError>) -> Value {
    match r {
        Ok(b) => json!({ "envelope": hex_out(&b) }),
        Err(e) => refused(signal_refusal(e)),
    }
}

#[derive(serde::Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum OwnDeviceLanOp {
    /// `{devices}`: the own devices a channel may be opened with right now.
    Devices,
    /// `{envelopes: [{deviceId, envelope}]}`, one for each own device, or only for `deviceId`.
    Seal {
        signal: String,
        session_id: String,
        sdp: String,
        #[serde(default)]
        device_id: Option<String>,
    },
    /// `{deviceId, kind, sessionId, sdp}` of the envelope one of our devices sealed for this one.
    Open { envelopes: Vec<String> },
}

pub fn own_device_lan<R: super::RngCore + super::CryptoRng>(
    core: &mut om_core::Core<R>,
    ctx: &super::ProfileExecutionContext,
    op: OwnDeviceLanOp,
) -> Result<Value, super::CoreError> {
    Ok(match op {
        OwnDeviceLanOp::Devices => json!({ "devices": core.own_lan_devices(ctx)? }),
        OwnDeviceLanOp::Seal {
            signal,
            session_id,
            sdp,
            device_id,
        } => {
            let Some((kind, sid)) = lan_signal_args(&signal, &session_id) else {
                return Ok(refused("malformed"));
            };
            match core.own_lan_signal_seal(ctx, kind, sid, &sdp, device_id.as_deref())? {
                Ok(all) => json!({ "envelopes": all.iter()
                    .map(|(d, e)| json!({ "deviceId": d, "envelope": hex_out(e) }))
                    .collect::<Vec<_>>() }),
                Err(e) => refused(signal_refusal(e)),
            }
        }
        OwnDeviceLanOp::Open { envelopes } => {
            let Some(bytes) = envelopes
                .iter()
                .map(|e| lan_bytes(e))
                .collect::<Option<Vec<_>>>()
            else {
                return Ok(refused("malformed"));
            };
            match core.own_lan_signal_open(ctx, &bytes)? {
                Ok((device, opened)) => {
                    let mut v = lan_signal_opened(Ok(opened));
                    v["deviceId"] = json!(device);
                    v
                }
                Err(e) => refused(signal_refusal(e)),
            }
        }
    })
}

pub fn lan_signal_opened(
    r: Result<
        (om_core::crypto::lan_signal::Kind, [u8; 16], String),
        om_core::crypto::lan_signal::SignalError,
    >,
) -> Value {
    use om_core::crypto::lan_signal::Kind;
    match r {
        Ok((k, sid, sdp)) => json!({
            "kind": if k == Kind::Offer { "offer" } else { "answer" },
            "sessionId": hex_out(&sid),
            "sdp": sdp,
        }),
        Err(e) => refused(signal_refusal(e)),
    }
}

pub fn lan_frame_decode(bytes_hex: &str) -> Value {
    let Some(b) = hex_vec(bytes_hex) else {
        return refused("malformed");
    };
    match om_core::lan_frame::decode(&b) {
        Err(e) => refused(e),
        Ok(Frame::Begin {
            transfer_id,
            object_kind,
            total_bytes,
            sha256,
        }) => {
            json!({ "kind": "begin", "transferId": hex_out(&transfer_id), "objectKind": object_kind, "totalBytes": total_bytes, "sha256": hex_out(&sha256) })
        }
        Ok(Frame::Chunk {
            transfer_id,
            offset,
            bytes,
        }) => {
            json!({ "kind": "chunk", "transferId": hex_out(&transfer_id), "offset": offset, "bytes": hex_out(&bytes) })
        }
        Ok(Frame::End { transfer_id }) => {
            json!({ "kind": "end", "transferId": hex_out(&transfer_id) })
        }
        Ok(Frame::Ack {
            transfer_id,
            offset,
        }) => json!({ "kind": "ack", "transferId": hex_out(&transfer_id), "offset": offset }),
        Ok(Frame::Error { id, code }) => {
            json!({ "kind": "error", "id": hex_out(&id), "code": code })
        }
        Ok(Frame::Receipt { transfer_id, tag }) => {
            json!({ "kind": "receipt", "transferId": hex_out(&transfer_id), "tag": hex_out(&tag) })
        }
        Ok(Frame::FetchAsyncKey {
            request_id,
            device_id,
            profile,
            capability,
        }) => {
            json!({ "kind": "fetch_async_key", "requestId": hex_out(&request_id), "deviceId": hex_out(&device_id), "profile": profile, "capability": hex_out(&capability) })
        }
        Ok(Frame::FetchBlob {
            request_id,
            capability,
            blob_id,
            ciphertext_digest,
        }) => {
            json!({ "kind": "fetch_blob", "requestId": hex_out(&request_id), "capability": hex_out(&capability), "blobId": hex_out(&blob_id), "ciphertextDigest": hex_out(&ciphertext_digest) })
        }
        // Typing (ADR-0288) is decoded so the host can route it to `typing_do`; it is never encoded here, only by
        // `typing_do`, which applies the switches and the rate rule.
        Ok(Frame::Typing { start }) => {
            json!({ "kind": "typing", "state": if start { "start" } else { "stop" } })
        }
    }
}

// ---- Typing hints (ADR-0288) -----------------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TypingOp {
    /// The person typed in this conversation's composer.
    Input,
    /// The person sent, cleared or left the text.
    Done,
    /// A typing frame arrived on this conversation's open channel (`start` true for start, false for stop).
    Received { start: bool },
    /// What to show now.
    View,
    /// The channel closed or the conversation was left: forget everything for it.
    Closed,
}

/// One typing step for one conversation whose channel is already open. `allowed` is Core's answer for this conversation
/// now; `now` is the instance's monotonic clock. Answers `{frame, visible, hideInMs}`: `frame` is the hex to send on the
/// open channel, or null. Nothing here opens a channel, and nothing is kept beyond the open channel's life.
pub fn typing_do(
    h: &mut Handles,
    conversation: &str,
    op: TypingOp,
    allowed: om_core::engine::TypingAllowed,
    now: u64,
) -> Value {
    if let TypingOp::Closed = op {
        h.typing.remove(conversation);
        return json!({ "frame": null, "visible": false, "hideInMs": 0 });
    }
    if !h.typing.contains_key(conversation) && h.typing.len() >= MAX_HANDLES {
        return refused("too_many");
    }
    let (sender, receiver) = h.typing.entry(conversation.to_string()).or_default();
    let out = match op {
        TypingOp::Input => sender.input(now, allowed.send),
        TypingOp::Done => sender.done(now).filter(|_| allowed.send),
        TypingOp::Received { start } => {
            receiver.frame(start, now, allowed.show);
            None
        }
        TypingOp::View | TypingOp::Closed => None,
    };
    if !allowed.show {
        receiver.clear();
    }
    let frame = out.and_then(|start| encode_frame(&Frame::Typing { start }));
    json!({
        "frame": frame.map(|b| hex_out(&b)),
        "visible": receiver.visible(now),
        "hideInMs": receiver.remaining(now),
    })
}

#[cfg(test)]
mod typing_tests {
    use super::*;
    use om_core::engine::TypingAllowed;

    const BOTH: TypingAllowed = TypingAllowed {
        send: true,
        show: true,
    };
    const NONE: TypingAllowed = TypingAllowed {
        send: false,
        show: false,
    };

    #[test]
    fn a_start_goes_out_once_per_refresh_and_only_when_allowed() {
        let mut h = Handles::default();
        let v = typing_do(&mut h, "c", TypingOp::Input, NONE, 0);
        assert_eq!(v["frame"], Value::Null, "off: nothing is sent");
        let v = typing_do(&mut h, "c", TypingOp::Input, BOTH, 1);
        assert_eq!(v["frame"], "a3000101091001", "TYPE-01 start");
        let v = typing_do(&mut h, "c", TypingOp::Input, BOTH, 3_000);
        assert_eq!(v["frame"], Value::Null);
        let v = typing_do(&mut h, "c", TypingOp::Done, BOTH, 3_500);
        assert_eq!(v["frame"], "a3000101091002", "TYPE-01 stop");
        let v = typing_do(&mut h, "c", TypingOp::Done, BOTH, 3_600);
        assert_eq!(v["frame"], Value::Null);
    }

    #[test]
    fn a_received_start_shows_for_eight_seconds_on_the_receivers_clock() {
        let mut h = Handles::default();
        let v = typing_do(&mut h, "c", TypingOp::Received { start: true }, BOTH, 100);
        assert_eq!(
            (v["visible"].clone(), v["hideInMs"].clone()),
            (json!(true), json!(8_000))
        );
        let v = typing_do(&mut h, "c", TypingOp::View, BOTH, 8_100);
        assert_eq!(v["visible"], false);
        // showing turned off clears a hint that is up
        typing_do(
            &mut h,
            "c",
            TypingOp::Received { start: true },
            BOTH,
            20_000,
        );
        let v = typing_do(&mut h, "c", TypingOp::View, NONE, 20_001);
        assert_eq!(v["visible"], false);
        // closed forgets the conversation
        typing_do(&mut h, "c", TypingOp::Closed, BOTH, 20_002);
        assert!(h.typing.is_empty());
    }

    #[test]
    fn typing_decodes_for_routing_but_is_never_encoded_by_the_generic_command() {
        assert_eq!(
            lan_frame_decode("a3000101091001"),
            json!({ "kind": "typing", "state": "start" })
        );
        assert_eq!(
            lan_frame_decode("a3000101091002"),
            json!({ "kind": "typing", "state": "stop" })
        );
        assert!(
            serde_json::from_value::<FrameIn>(json!({ "kind": "typing", "state": 1 })).is_err()
        );
    }

    #[test]
    fn the_number_of_conversations_held_is_bounded() {
        let mut h = Handles::default();
        for i in 0..MAX_HANDLES {
            typing_do(&mut h, &i.to_string(), TypingOp::View, BOTH, 0);
        }
        assert_eq!(
            typing_do(&mut h, "one-more", TypingOp::View, BOTH, 0),
            json!({ "refused": "too_many" })
        );
    }
}

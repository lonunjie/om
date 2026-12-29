// SPDX-License-Identifier: MPL-2.0
//! The bot program's commands (ADR-0442; feature `scope-engines`). Stateless: each call takes the bot's saved state and
//! answers with the new one, so the program around it holds the only copy and writes it where its owner keeps secrets.

use super::{sealed_json, unhex};
use om_core::crypto::hex;
use om_core::crypto::rng::system_rng;
use om_core::groups::bot::{Bot, BotEnv, Heard};
use om_core::groups::bot_card::BotLink;
use om_core::host::CoreError;
use om_core::route::RoomRouteOffer;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum BotOp {
    /// A new bot with its own keys, for the service its owner's control head will name.
    New { service_id: String },
    /// Who the bot is, the groups it is in and the mailboxes to read.
    About,
    /// A KeyPackage and a route for one member to add the bot with.
    Offer { profile: u64 },
    /// A card to be added with (ADR-0443), sealed for the bot's BlobStore.
    Card { profile: u64, name: String },
    /// The link to a card once it is in the BlobStore; `receipt` is what the store answered.
    CardLink {
        blob_id: String,
        key: String,
        size: u64,
        receipt: String,
    },
    /// Where the blobs of a large frame are.
    LargeRef { wrapper: String },
    /// One frame from one of the bot's mailboxes, with the blobs of a large one.
    Receive {
        wrapper: String,
        #[serde(default)]
        blobs: Vec<String>,
    },
    Send {
        conversation_id: String,
        text: String,
    },
    /// Renew routes near their end; `announce` says where the bot is to every group (on start).
    Renew {
        #[serde(default)]
        announce: bool,
    },
}

fn refused(e: om_core::groups::GroupError) -> Value {
    json!({ "refused": e.0 })
}

fn b32(h: &str) -> Result<[u8; 32], CoreError> {
    unhex(h)?
        .try_into()
        .map_err(|_| CoreError::Invalid("bot card"))
}

/// What a member's app reads from a bot's link (ADR-0443): without `blob`, where the card is; with it, whose card it is.
pub fn read_link(link: &str, blob: Option<&str>, now_ms: u64) -> Result<Value, CoreError> {
    let parsed = match BotLink::parse(link) {
        Ok(l) => l,
        Err(e) => return Ok(refused(e)),
    };
    Ok(match blob {
        None => json!({
            "locations": parsed.locations,
            "readCap": hex(&parsed.read_cap),
            "digest": hex(&parsed.digest),
            "length": parsed.sealed_len(),
        }),
        Some(b) => match parsed.open(&unhex(b)?, now_ms / 1000) {
            Ok(card) => json!({ "name": card.name, "serviceId": hex(&card.service_id) }),
            Err(e) => refused(e),
        },
    })
}

pub fn run(
    state: Option<&str>,
    now_ms: u64,
    mut offers: Vec<RoomRouteOffer>,
    op: BotOp,
) -> Result<Value, CoreError> {
    let mut rng = system_rng();
    let mut bot = match (&op, state) {
        (BotOp::New { service_id }, None) => {
            let id = unhex(service_id)?
                .try_into()
                .map_err(|_| CoreError::Invalid("service id"))?;
            match Bot::new(&mut rng, id) {
                Ok(bot) => bot,
                Err(e) => return Ok(refused(e)),
            }
        }
        (BotOp::New { .. }, Some(_)) | (_, None) => return Err(CoreError::Invalid("bot state")),
        (_, Some(s)) => match Bot::load(s.as_bytes()) {
            Ok(bot) => bot,
            Err(e) => return Ok(refused(e)),
        },
    };
    let mut env = BotEnv {
        rng: &mut rng,
        now_ms,
        offers: &mut offers,
    };
    let mut out = match op {
        BotOp::New { .. } | BotOp::About => {
            let id = bot.identity();
            json!({
                "serviceId": hex(&id.service_id),
                "endpointId": hex(&id.endpoint_id),
                "endpointKey": hex(&id.endpoint_key),
                "groups": bot.groups().into_iter().map(|(c, n)| json!({ "conversationId": c, "name": n })).collect::<Vec<_>>(),
                "mailboxes": bot.mailboxes(now_ms / 1000).into_iter().map(|(m, r)| json!({ "mailbox": m, "relayUri": r })).collect::<Vec<_>>(),
            })
        }
        BotOp::Offer { profile } => match bot.offer(&mut env, profile) {
            Ok(o) => json!({ "keyPackage": hex(&o.key_package), "route": hex(&o.route) }),
            Err(e) => return Ok(refused(e)),
        },
        BotOp::Card { profile, name } => match bot.card(&mut env, profile, &name) {
            Ok(c) => json!({
                "blobId": hex(&c.blob_id),
                "key": hex(&c.key),
                "digest": hex(&c.digest),
                "size": c.size,
                "ciphertext": hex(&c.ciphertext),
            }),
            Err(e) => return Ok(refused(e)),
        },
        BotOp::CardLink {
            blob_id,
            key,
            size,
            receipt,
        } => {
            let Some(receipt) = om_core::host::BlobReceipt::from_bytes(&unhex(&receipt)?) else {
                return Ok(json!({ "refused": "large_receipt_invalid" }));
            };
            let link = BotLink {
                blob_id: b32(&blob_id)?,
                key: b32(&key)?,
                digest: receipt.digest,
                size,
                read_cap: receipt.read_cap,
                locations: receipt.locations,
            };
            match link.encode() {
                Ok(link) => json!({ "link": link }),
                Err(e) => return Ok(refused(e)),
            }
        }
        BotOp::LargeRef { wrapper } => {
            let pieces: Vec<Value> = bot
                .large_ref(now_ms / 1000, &unhex(&wrapper)?)
                .map(|r| r.pieces())
                .unwrap_or_default()
                .iter()
                .map(|p| {
                    json!({
                        "locations": p.locations,
                        "readCap": hex(&p.read_cap),
                        "digest": hex(&p.digest),
                        "length": p.size.saturating_add(om_core::attach::TAG_LEN),
                    })
                })
                .collect();
            json!({ "pieces": pieces })
        }
        BotOp::Receive { wrapper, blobs } => {
            let wrapper = unhex(&wrapper)?;
            let blobs = blobs
                .iter()
                .map(|b| unhex(b))
                .collect::<Result<Vec<_>, _>>()?;
            let slices: Vec<&[u8]> = blobs.iter().map(Vec::as_slice).collect();
            let step = match bot.receive(
                &mut env,
                &wrapper,
                (!slices.is_empty()).then_some(&slices[..]),
            ) {
                Ok(step) => step,
                Err(e) => return Ok(refused(e)),
            };
            let heard: Vec<Value> = step
                .heard
                .into_iter()
                .map(|h| match h {
                    Heard::Joined {
                        conversation_id,
                        name,
                    } => json!({ "kind": "joined", "conversationId": conversation_id, "name": name }),
                    Heard::Message {
                        conversation_id,
                        id,
                        account,
                        text,
                        at_ms,
                    } => json!({ "kind": "message", "conversationId": conversation_id, "id": id, "account": account, "text": text, "atMs": at_ms }),
                    Heard::Removed { conversation_id } => {
                        json!({ "kind": "removed", "conversationId": conversation_id })
                    }
                })
                .collect();
            json!({ "heard": heard, "out": sealed_json(&step.out) })
        }
        BotOp::Send {
            conversation_id,
            text,
        } => match bot.send(&mut env, &conversation_id, &text) {
            Ok((id, frames)) => json!({ "id": hex(&id), "out": sealed_json(&frames) }),
            Err(e) => return Ok(refused(e)),
        },
        BotOp::Renew { announce } => match bot.renew(&mut env, announce) {
            Ok(frames) => json!({ "out": sealed_json(&frames) }),
            Err(e) => return Ok(refused(e)),
        },
    };
    out["state"] =
        json!(String::from_utf8(bot.save()).map_err(|_| CoreError::Invalid("bot state"))?);
    // Offers not used, so the program can keep them for the next call.
    out["offers"] = serde_json::to_value(&offers).unwrap_or(Value::Null);
    Ok(out)
}

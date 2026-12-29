// SPDX-License-Identifier: MPL-2.0
//! `channel_do` (ADR-0365): the app's commands over `om_core::channel`. The writer's secret state stays in the encrypted
//! profile; a follower's verified view is held in memory and rebuilt from the logs. Nothing here touches the network.

use om_core::Core;
use om_core::api::ProfileExecutionContext;
use om_core::channel::{Error, Owner, Reader, SEGMENT_EVENTS};
use om_core::crypto::rng::{CryptoRng, RngCore};
use om_core::crypto::{hex, unhex};
use om_core::host::{Commit, CoreError};
use om_core::state::SecretHex;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const MAX_READERS: usize = 64;

#[derive(Deserialize)]
pub struct Segment {
    #[serde(rename = "publicKey")]
    public_key: String,
    events: Vec<String>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum ChannelOp {
    Create {
        name: String,
        #[serde(default)]
        description: String,
    },
    List,
    Owned {
        channel: String,
    },
    Post {
        channel: String,
        text: String,
    },
    Edit {
        channel: String,
        post_id: String,
        text: String,
    },
    Retract {
        channel: String,
        post_id: String,
    },
    Rotate {
        channel: String,
    },
    /// The discussion group's ConversationID, or null for none (ADR-0439).
    Discuss {
        channel: String,
        discussion: Option<String>,
    },
    Uploaded {
        channel: String,
    },
    Sync {
        channel: String,
        control: Vec<String>,
    },
    Delete {
        channel: String,
    },
    Open {
        channel: String,
        pin: String,
        control: Vec<String>,
    },
    Accept {
        channel: String,
        #[serde(default)]
        control: Vec<String>,
        #[serde(default)]
        segment: Option<Segment>,
    },
    View {
        channel: String,
    },
    Close {
        channel: String,
    },
}

type Key = (String, String);

#[derive(Default)]
pub struct Handles {
    readers: BTreeMap<Key, Reader>,
    /// Channels whose logs were read back since the profile was opened, so their stored tip can be signed on.
    synced: BTreeSet<Key>,
}

fn code(e: Error) -> &'static str {
    match e {
        Error::Malformed => "malformed",
        Error::PinMismatch => "pin_mismatch",
        Error::BadSignature => "bad_signature",
        Error::Refused => "refused",
        Error::Limit => "limit",
        Error::TipUnknown => "tip_unknown",
        Error::Pending => "pending",
        Error::RotationNeeded => "rotation_needed",
        Error::Full => "full",
        Error::TooLong => "too_long",
        Error::UnknownPost => "unknown_post",
    }
}

fn refused(reason: &str) -> Value {
    json!({ "refused": reason })
}

fn bytes(h: &str) -> Result<Vec<u8>, &'static str> {
    unhex(h).map_err(|_| "malformed")
}

fn all_bytes(h: &[String]) -> Result<Vec<Vec<u8>>, &'static str> {
    h.iter().map(|x| bytes(x)).collect()
}

fn fixed<const N: usize>(h: &str) -> Result<[u8; N], &'static str> {
    bytes(h)?.try_into().map_err(|_| "malformed")
}

/// What the app needs to upload and show for a channel it writes. No signing key; `publishCap` is the upload
/// capability, to be sent to the channel's Beacon only.
fn owned(o: &Owner) -> Value {
    let (name, description) = o.profile().unwrap_or_default();
    json!({
        "channel": hex(&o.publication_id()),
        "name": name,
        "description": description,
        "discussion": o.discussion().map(|d| hex(&d)),
        "pin": o.pin().map(|p| hex(&p)).unwrap_or_default(),
        "control": o.control_log().iter().map(|c| hex(c)).collect::<Vec<_>>(),
        "publicKey": hex(o.public_key()),
        "publishCap": hex(o.publish_cap()),
        "pending": o.pending().map(hex),
        "tipKnown": o.tip_known(),
        "keyLost": o.key_lost(),
        "needsRotation": o.needs_rotation(),
        "segmentEvents": SEGMENT_EVENTS,
    })
}

impl Handles {
    pub fn close_profile(&mut self, profile: &str) {
        self.readers.retain(|(p, _), _| p != profile);
        self.synced.retain(|(p, _)| p != profile);
    }

    fn load(&self, key: &Key, stored: &SecretHex) -> Result<Owner, &'static str> {
        let mut o = Owner::from_bytes(&bytes(stored)?).map_err(code)?;
        if self.synced.contains(key) {
            o.assume_synced();
        }
        Ok(o)
    }

    /// One change to a stored channel: `{channel.., commit}`, plus what `f` returns, or `{refused}` with nothing stored.
    fn change<R: RngCore + CryptoRng>(
        &mut self,
        core: &mut Core<R>,
        ctx: &ProfileExecutionContext,
        channel: &str,
        f: impl FnOnce(&mut Owner, &mut R, u64) -> Result<Value, &'static str>,
    ) -> Result<Value, CoreError> {
        let key = (ctx.profile_id.clone(), channel.to_string());
        let (result, commit) = core.channel_step(ctx, |map, rng, now| {
            let mut o = self.load(&key, map.get(channel).ok_or("unknown_channel")?)?;
            let extra = f(&mut o, rng, now)?;
            map.insert(channel.into(), hex(&o.to_bytes()).into());
            Ok::<_, &'static str>((o, extra))
        })?;
        Ok(match result {
            Ok((o, extra)) => {
                if o.tip_known() {
                    self.synced.insert(key);
                }
                reply(&o, extra, commit)
            }
            Err(reason) => refused(reason),
        })
    }

    pub fn run<R: RngCore + CryptoRng>(
        &mut self,
        core: &mut Core<R>,
        ctx: &ProfileExecutionContext,
        op: ChannelOp,
    ) -> Result<Value, CoreError> {
        core.community_reader(ctx)?;
        let key = |channel: &str| (ctx.profile_id.clone(), channel.to_string());
        match op {
            ChannelOp::Create { name, description } => {
                let (result, commit) = core.channel_step(ctx, |map, rng, _| {
                    let o = Owner::create(&name, &description, rng).map_err(code)?;
                    map.insert(hex(&o.publication_id()), hex(&o.to_bytes()).into());
                    Ok::<_, &'static str>(o)
                })?;
                Ok(match result {
                    Ok(o) => {
                        self.synced.insert(key(&hex(&o.publication_id())));
                        reply(&o, json!({}), commit)
                    }
                    Err(reason) => refused(reason),
                })
            }
            ChannelOp::List => Ok(json!({
                "channels": core
                    .channels(ctx)?
                    .iter()
                    .filter_map(|(id, s)| self.load(&key(id), s).ok())
                    .map(|o| owned(&o))
                    .collect::<Vec<_>>()
            })),
            ChannelOp::Owned { channel } => Ok(core
                .channels(ctx)?
                .get(&channel)
                .ok_or("unknown_channel")
                .and_then(|s| self.load(&key(&channel), s))
                .map_or_else(refused, |o| owned(&o))),
            ChannelOp::Post { channel, text } => self.change(core, ctx, &channel, |o, rng, now| {
                let (id, event) = o.post(&text, now, rng).map_err(code)?;
                Ok(json!({ "postId": hex(&id), "event": hex(&event) }))
            }),
            ChannelOp::Edit {
                channel,
                post_id,
                text,
            } => self.change(core, ctx, &channel, |o, rng, now| {
                let event = o.edit(fixed(&post_id)?, &text, now, rng).map_err(code)?;
                Ok(json!({ "postId": post_id, "event": hex(&event) }))
            }),
            ChannelOp::Retract { channel, post_id } => {
                self.change(core, ctx, &channel, |o, rng, now| {
                    let event = o.retract(fixed(&post_id)?, now, rng).map_err(code)?;
                    Ok(json!({ "postId": post_id, "event": hex(&event) }))
                })
            }
            ChannelOp::Rotate { channel } => self.change(core, ctx, &channel, |o, rng, _| {
                o.rotate(rng).map_err(code)?;
                Ok(json!({}))
            }),
            ChannelOp::Discuss {
                channel,
                discussion,
            } => self.change(core, ctx, &channel, |o, rng, _| {
                let discussion = discussion.as_deref().map(fixed::<32>).transpose()?;
                o.set_discussion(discussion.as_ref(), rng).map_err(code)?;
                Ok(json!({}))
            }),
            ChannelOp::Uploaded { channel } => self.change(core, ctx, &channel, |o, _, _| {
                o.uploaded();
                Ok(json!({}))
            }),
            ChannelOp::Sync { channel, control } => {
                let Some(reader) = self.readers.remove(&key(&channel)) else {
                    return Ok(refused("not_open"));
                };
                let out = self.change(core, ctx, &channel, |o, _, _| {
                    o.sync(&all_bytes(&control)?, &reader).map_err(code)?;
                    Ok(json!({}))
                });
                self.readers.insert(key(&channel), reader);
                out
            }
            ChannelOp::Delete { channel } => {
                let (found, commit) =
                    core.channel_step(ctx, |map, _, _| map.remove(&channel).is_some())?;
                self.synced.remove(&key(&channel));
                Ok(json!({ "done": found, "commit": commit }))
            }
            ChannelOp::Open {
                channel,
                pin,
                control,
            } => {
                if self.readers.len() >= MAX_READERS && !self.readers.contains_key(&key(&channel)) {
                    return Ok(refused("too_many_handles"));
                }
                let opened = fixed(&channel).and_then(|id| {
                    Reader::open(id, &fixed(&pin)?, &all_bytes(&control)?).map_err(code)
                });
                Ok(match opened {
                    Ok(reader) => {
                        let out = view(&reader);
                        self.readers.insert(key(&channel), reader);
                        out
                    }
                    Err(reason) => refused(reason),
                })
            }
            ChannelOp::Accept {
                channel,
                control,
                segment,
            } => {
                let Some(reader) = self.readers.get_mut(&key(&channel)) else {
                    return Ok(refused("not_open"));
                };
                Ok(
                    accept(reader, &control, segment).map_or_else(refused, |ignored| {
                        let mut out = view(reader);
                        out["ignored"] = json!(ignored);
                        out
                    }),
                )
            }
            ChannelOp::View { channel } => Ok(self
                .readers
                .get(&key(&channel))
                .map_or_else(|| refused("not_open"), view)),
            ChannelOp::Close { channel } => {
                Ok(json!({ "done": self.readers.remove(&key(&channel)).is_some() }))
            }
        }
    }
}

fn reply(o: &Owner, extra: Value, commit: Option<Commit>) -> Value {
    let mut out = owned(o);
    if let (Some(out), Value::Object(extra)) = (out.as_object_mut(), extra) {
        out.extend(extra);
        out.insert("commit".into(), json!(commit));
    }
    out
}

/// Returns how many events the channel's rules did not apply (duplicates included).
fn accept(
    reader: &mut Reader,
    control: &[String],
    segment: Option<Segment>,
) -> Result<usize, &'static str> {
    for state in control {
        reader.accept_control(&bytes(state)?).map_err(code)?;
    }
    let mut ignored = 0;
    if let Some(s) = segment {
        reader.open_segment(&bytes(&s.public_key)?).map_err(code)?;
        for event in &s.events {
            if reader.accept_event(&bytes(event)?).map_err(code)?
                != om_core::publication::EventOutcome::Accepted
            {
                ignored += 1;
            }
        }
    }
    Ok(ignored)
}

fn view(reader: &Reader) -> Value {
    let (name, description) = reader.profile();
    json!({
        "name": name,
        "description": description,
        "discussion": reader.discussion().map(hex),
        "segments": reader.segments().iter().map(|k| hex(k)).collect::<Vec<_>>(),
        "posts": reader.posts().iter().map(|p| json!({
            "postId": hex(&p.post_id),
            "timeMs": p.time_ms,
            "edited": p.edited,
            "retracted": p.retracted,
            "text": p.text,
        })).collect::<Vec<_>>(),
    })
}

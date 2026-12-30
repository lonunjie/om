// SPDX-License-Identifier: MPL-2.0
//! `channel_do` (ADR-0365): the app's commands over `om_core::channel`. The writer's secret state stays in the encrypted
//! profile; a follower's verified view is held in memory and rebuilt from the logs. Nothing here touches the network.

use om_core::Core;
use om_core::api::ProfileExecutionContext;
use om_core::backup::MAX_OWN_CHANNELS;
use om_core::channel::{
    Error, Owner, Poster, PosterStatus, Reader, SEGMENT_EVENTS, open_photo, photo_ref, seal_photo,
};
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
        /// Encoded photo references (ADR-0452), already stored on the Beacon the post goes to.
        #[serde(default)]
        photos: Vec<String>,
    },
    Edit {
        channel: String,
        post_id: String,
        text: String,
        #[serde(default)]
        photos: Vec<String>,
    },
    /// Encrypts a photo to be stored on a Beacon. `seed` is 64 fresh random bytes.
    SealPhoto {
        seed: String,
        data: String,
        media_type: String,
        width: u32,
        height: u32,
    },
    /// The bytes of a fetched photo, only when they are what its reference names.
    OpenPhoto {
        photo: String,
        data: String,
    },
    Retract {
        channel: String,
        post_id: String,
    },
    Rotate {
        channel: String,
    },
    /// Lists someone's key so they can post, from their Beacon at `location` (ADR-0444). The channel is open.
    AddPoster {
        channel: String,
        key_ref: String,
        location: String,
        #[serde(default)]
        label: String,
        /// Shown to readers beside this poster's posts.
        #[serde(default)]
        name: Option<String>,
    },
    RemovePoster {
        channel: String,
        key_ref: String,
    },
    /// Publishes the key followers seal their names to, on a channel made before there was one (ADR-0365 amendment).
    PublishFollowerKey {
        channel: String,
    },
    /// `name` sealed to the open channel's owner, for the entry `follower`. `sealed` is null without a published key.
    SealFollower {
        channel: String,
        follower: String,
        name: String,
    },
    /// The names behind an owned channel's `[follower, sealed]` pairs, null where one is not readable.
    FollowerNames {
        channel: String,
        named: Vec<(String, String)>,
    },
    /// Makes this device's key for posting in someone else's open channel.
    Join {
        channel: String,
        channel_beacon: String,
        own_beacon: String,
    },
    /// This device's posting state for a channel, with where its key stands when the channel is open.
    Posting {
        channel: String,
    },
    /// A new posting key, to ask with again.
    Renew {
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
        "followerKey": o.follower_key_published(),
        "posters": o.posters().iter().map(|(w, label)| json!({
            "keyRef": hex(&w.key_ref),
            "location": w.location,
            "label": label,
            "name": w.name,
        })).collect::<Vec<_>>(),
    })
}

/// What the app needs for a channel this device posts in and does not own. `status` is null until the channel is read.
fn posting(p: &Poster, reader: Option<&Reader>) -> Value {
    json!({
        "channel": hex(&p.publication_id()),
        "pin": hex(&p.pin()),
        "keyRef": hex(&p.key_ref()),
        "publicKey": hex(p.public_key()),
        "publishCap": hex(p.publish_cap()),
        "channelBeacon": p.channel_beacon(),
        "ownBeacon": p.own_beacon(),
        "pending": p.pending().map(hex),
        "tipKnown": p.tip_known(),
        "status": reader.map(|r| match p.status(r) {
            PosterStatus::Waiting => "waiting",
            PosterStatus::Listed => "listed",
            PosterStatus::Full => "full",
            PosterStatus::Removed => "removed",
        }),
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

    fn load_poster(&self, key: &Key, stored: &SecretHex) -> Result<Poster, &'static str> {
        let mut p = Poster::from_bytes(&bytes(stored)?).map_err(code)?;
        if self.synced.contains(key) {
            p.assume_synced();
        }
        Ok(p)
    }

    /// Whether this profile posts in `channel` without owning it.
    fn posts_in<R: RngCore + CryptoRng>(
        &self,
        core: &Core<R>,
        ctx: &ProfileExecutionContext,
        channel: &str,
    ) -> Result<bool, CoreError> {
        let key = (ctx.profile_id.clone(), channel.to_string());
        Ok(core
            .channels(ctx)?
            .get(channel)
            .is_some_and(|s| self.load_poster(&key, s).is_ok()))
    }

    /// [`Handles::change`] for a poster's state.
    fn change_poster<R: RngCore + CryptoRng>(
        &mut self,
        core: &mut Core<R>,
        ctx: &ProfileExecutionContext,
        channel: &str,
        f: impl FnOnce(&mut Poster, Option<&Reader>, &mut R, u64) -> Result<Value, &'static str>,
    ) -> Result<Value, CoreError> {
        let key = (ctx.profile_id.clone(), channel.to_string());
        let reader = self.readers.remove(&key);
        let step = core.channel_step(ctx, |map, rng, now| {
            let mut p = self.load_poster(&key, map.get(channel).ok_or("unknown_channel")?)?;
            let extra = f(&mut p, reader.as_ref(), rng, now)?;
            map.insert(channel.into(), hex(&p.to_bytes()).into());
            Ok::<_, &'static str>((p, extra))
        });
        let out = step.map(|(result, commit)| match result {
            Ok((p, extra)) => {
                if p.tip_known() {
                    self.synced.insert(key.clone());
                }
                merged(posting(&p, reader.as_ref()), extra, commit)
            }
            Err(reason) => refused(reason),
        });
        if let Some(r) = reader {
            self.readers.insert(key, r);
        }
        out
    }

    /// [`Handles::change`] with the channel as read at hand, which it may need.
    fn change_reading<R: RngCore + CryptoRng>(
        &mut self,
        core: &mut Core<R>,
        ctx: &ProfileExecutionContext,
        channel: &str,
        f: impl FnOnce(&mut Owner, Option<&Reader>, &mut R, u64) -> Result<Value, &'static str>,
    ) -> Result<Value, CoreError> {
        let key = (ctx.profile_id.clone(), channel.to_string());
        let reader = self.readers.remove(&key);
        let out = self.change(core, ctx, channel, |o, rng, now| {
            f(o, reader.as_ref(), rng, now)
        });
        if let Some(r) = reader {
            self.readers.insert(key, r);
        }
        out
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
            ChannelOp::List => {
                let stored = core.channels(ctx)?;
                Ok(json!({
                    "channels": stored
                        .iter()
                        .filter_map(|(id, s)| self.load(&key(id), s).ok())
                        .map(|o| owned(&o))
                        .collect::<Vec<_>>(),
                    "writing": stored
                        .iter()
                        .filter_map(|(id, s)| self.load_poster(&key(id), s).ok())
                        .map(|p| posting(&p, self.readers.get(&key(&hex(&p.publication_id())))))
                        .collect::<Vec<_>>(),
                }))
            }
            ChannelOp::Owned { channel } => Ok(core
                .channels(ctx)?
                .get(&channel)
                .ok_or("unknown_channel")
                .and_then(|s| self.load(&key(&channel), s))
                .map_or_else(refused, |o| owned(&o))),
            ChannelOp::Post {
                channel,
                text,
                photos,
            } if self.posts_in(core, ctx, &channel)? => {
                self.change_poster(core, ctx, &channel, |p, reader, rng, now| {
                    let reader = reader.ok_or("not_open")?;
                    let (id, event) = p
                        .post_with(&text, &all_bytes(&photos)?, reader, now, rng)
                        .map_err(code)?;
                    Ok(json!({ "postId": hex(&id), "event": hex(&event) }))
                })
            }
            ChannelOp::Post {
                channel,
                text,
                photos,
            } => self.change(core, ctx, &channel, |o, rng, now| {
                let (id, event) = o
                    .post_with(&text, &all_bytes(&photos)?, now, rng)
                    .map_err(code)?;
                Ok(json!({ "postId": hex(&id), "event": hex(&event) }))
            }),
            ChannelOp::Edit {
                channel,
                post_id,
                text,
                photos,
            } if self.posts_in(core, ctx, &channel)? => {
                self.change_poster(core, ctx, &channel, |p, reader, rng, now| {
                    let reader = reader.ok_or("not_open")?;
                    let photos = all_bytes(&photos)?;
                    let event = p
                        .edit_with(fixed(&post_id)?, &text, &photos, reader, now, rng)
                        .map_err(code)?;
                    Ok(json!({ "postId": post_id, "event": hex(&event) }))
                })
            }
            ChannelOp::Edit {
                channel,
                post_id,
                text,
                photos,
            } => self.change(core, ctx, &channel, |o, rng, now| {
                let photos = all_bytes(&photos)?;
                let event = o
                    .edit_with(fixed(&post_id)?, &text, &photos, now, rng)
                    .map_err(code)?;
                Ok(json!({ "postId": post_id, "event": hex(&event) }))
            }),
            ChannelOp::Retract { channel, post_id } if self.posts_in(core, ctx, &channel)? => self
                .change_poster(core, ctx, &channel, |p, reader, rng, now| {
                    let reader = reader.ok_or("not_open")?;
                    let event = p
                        .retract(fixed(&post_id)?, reader, now, rng)
                        .map_err(code)?;
                    Ok(json!({ "postId": post_id, "event": hex(&event) }))
                }),
            ChannelOp::Retract { channel, post_id } => {
                self.change_reading(core, ctx, &channel, |o, reader, rng, now| {
                    let id = fixed(&post_id)?;
                    let event = match reader {
                        Some(r) => o.retract_any(id, r, now, rng),
                        None => o.retract(id, now, rng),
                    }
                    .map_err(code)?;
                    Ok(json!({ "postId": post_id, "event": hex(&event) }))
                })
            }
            ChannelOp::AddPoster {
                channel,
                key_ref,
                location,
                label,
                name,
            } => self.change_reading(core, ctx, &channel, |o, reader, rng, _| {
                let reader = reader.ok_or("not_open")?;
                o.add_writer(
                    &fixed(&key_ref)?,
                    &location,
                    &label,
                    name.as_deref(),
                    reader,
                    rng,
                )
                .map_err(code)?;
                Ok(json!({}))
            }),
            ChannelOp::RemovePoster { channel, key_ref } => {
                self.change_reading(core, ctx, &channel, |o, reader, rng, _| {
                    let reader = reader.ok_or("not_open")?;
                    o.remove_writer(&bytes(&key_ref)?, reader, rng)
                        .map_err(code)?;
                    Ok(json!({}))
                })
            }
            ChannelOp::Join {
                channel,
                channel_beacon,
                own_beacon,
            } => {
                let Some(reader) = self.readers.get(&key(&channel)) else {
                    return Ok(refused("not_open"));
                };
                let (result, commit) = core.channel_step(ctx, |map, rng, _| {
                    // Asking again keeps the key already made.
                    if let Some(stored) = map.get(&channel) {
                        return self.load_poster(&key(&channel), stored);
                    }
                    if map.len() >= MAX_OWN_CHANNELS {
                        return Err("limit");
                    }
                    let p =
                        Poster::join(reader, &channel_beacon, &own_beacon, rng).map_err(code)?;
                    map.insert(channel.clone(), hex(&p.to_bytes()).into());
                    Ok(p)
                })?;
                Ok(match result {
                    Ok(p) => {
                        let state = posting(&p, self.readers.get(&key(&channel)));
                        if p.tip_known() {
                            self.synced.insert(key(&channel));
                        }
                        merged(state, json!({}), commit)
                    }
                    Err(reason) => refused(reason),
                })
            }
            ChannelOp::Posting { channel } => Ok(core
                .channels(ctx)?
                .get(&channel)
                .ok_or("unknown_channel")
                .and_then(|s| self.load_poster(&key(&channel), s))
                .map_or_else(refused, |p| posting(&p, self.readers.get(&key(&channel))))),
            ChannelOp::Renew { channel } => {
                self.change_poster(core, ctx, &channel, |p, _, rng, _| {
                    p.renew(rng);
                    Ok(json!({}))
                })
            }
            ChannelOp::SealPhoto {
                seed,
                data,
                media_type,
                width,
                height,
            } => Ok(fixed::<64>(&seed)
                .and_then(|seed| {
                    seal_photo(&seed, &bytes(&data)?, &media_type, (width, height)).map_err(code)
                })
                .map_or_else(
                    refused,
                    |(photo, sealed)| json!({ "photo": photo_view(&photo), "data": hex(&sealed) }),
                )),
            ChannelOp::OpenPhoto { photo, data } => Ok(bytes(&photo)
                .and_then(|p| open_photo(&p, &bytes(&data)?).map_err(code))
                .map_or_else(refused, |plain| json!({ "data": hex(&plain) }))),
            ChannelOp::Rotate { channel } => self.change(core, ctx, &channel, |o, rng, _| {
                o.rotate(rng).map_err(code)?;
                Ok(json!({}))
            }),
            ChannelOp::PublishFollowerKey { channel } => {
                self.change(core, ctx, &channel, |o, rng, _| {
                    o.publish_follower_key(rng).map_err(code)?;
                    Ok(json!({}))
                })
            }
            ChannelOp::SealFollower {
                channel,
                follower,
                name,
            } => {
                let Some(reader) = self.readers.get(&key(&channel)) else {
                    return Ok(refused("not_open"));
                };
                // Only the random generator is used; a commit, if the step makes one, still has to reach the store.
                let (result, commit) = core.channel_step(ctx, |_, rng, _| {
                    reader
                        .seal_follower_name(&fixed(&follower)?, &name, rng)
                        .map_err(code)
                })?;
                Ok(result.map_or_else(
                    refused,
                    |sealed| json!({ "sealed": sealed.map(|s| hex(&s)), "commit": commit }),
                ))
            }
            ChannelOp::FollowerNames { channel, named } => Ok(core
                .channels(ctx)?
                .get(&channel)
                .ok_or("unknown_channel")
                .and_then(|s| self.load(&key(&channel), s))
                .map_or_else(refused, |o| {
                    let names: Vec<Option<String>> = named
                        .iter()
                        .map(|(follower, sealed)| {
                            o.open_follower_name(&fixed(follower).ok()?, &bytes(sealed).ok()?)
                        })
                        .collect();
                    json!({ "names": names })
                })),
            ChannelOp::Discuss {
                channel,
                discussion,
            } => self.change(core, ctx, &channel, |o, rng, _| {
                let discussion = discussion.as_deref().map(fixed::<32>).transpose()?;
                o.set_discussion(discussion.as_ref(), rng).map_err(code)?;
                Ok(json!({}))
            }),
            ChannelOp::Uploaded { channel } if self.posts_in(core, ctx, &channel)? => self
                .change_poster(core, ctx, &channel, |p, _, _, _| {
                    p.uploaded();
                    Ok(json!({}))
                }),
            ChannelOp::Uploaded { channel } => self.change(core, ctx, &channel, |o, _, _| {
                o.uploaded();
                Ok(json!({}))
            }),
            // A poster's own log is checked against the channel as read, which `control` is already part of.
            ChannelOp::Sync { channel, .. } if self.posts_in(core, ctx, &channel)? => self
                .change_poster(core, ctx, &channel, |p, reader, _, _| {
                    p.sync(reader.ok_or("not_open")?).map_err(code)?;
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
    merged(owned(o), extra, commit)
}

fn merged(mut out: Value, extra: Value, commit: Option<Commit>) -> Value {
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
    let Some(s) = segment else {
        return Ok(0);
    };
    // Bytes that are not hex count as a broken event, which in a poster's log stops that log alone.
    let events: Vec<Vec<u8>> = s
        .events
        .iter()
        .map(|e| bytes(e).unwrap_or_default())
        .collect();
    reader
        .accept_segment(&bytes(&s.public_key)?, &events)
        .map_err(code)
}

/// What the app needs to fetch, open and lay out a photo. `log` names it on the post's Beacon.
fn photo_view(encoded: &[u8]) -> Value {
    photo_ref(encoded).map_or(Value::Null, |r| {
        json!({
            "ref": hex(encoded),
            "log": hex(&r.ciphertext_digest),
            "mediaType": r.media_type,
            "size": r.plaintext_size,
            "width": r.width,
            "height": r.height,
        })
    })
}

fn view(reader: &Reader) -> Value {
    let (name, description) = reader.profile();
    json!({
        "name": name,
        "description": description,
        "discussion": reader.discussion().map(hex),
        "segments": reader.segments().iter().map(|k| hex(k)).collect::<Vec<_>>(),
        "writers": reader.writers().map(|w| json!({
            "keyRef": hex(&w.key_ref),
            "location": w.location,
            "current": reader.is_current(&w.key_ref),
        })).collect::<Vec<_>>(),
        "posts": reader.posts().iter().map(|p| json!({
            "postId": hex(&p.post_id),
            "timeMs": p.time_ms,
            "edited": p.edited,
            "retracted": p.retracted,
            "text": p.text,
            "photos": p.photos.iter().map(|r| photo_view(r)).collect::<Vec<_>>(),
            "writer": p.writer.as_deref().map(hex),
            "name": p.name,
        })).collect::<Vec<_>>(),
    })
}

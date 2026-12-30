// SPDX-License-Identifier: MPL-2.0
//! A bot's side of a group (ADR-0443; ADR-0309 slice 3). A bot is one endpoint of a `ServicePrincipal`: a program with
//! its own key, running on someone's computer, that is a full member of the groups it was added to. This module is all
//! of the protocol it speaks, so the program around it only moves sealed frames and words.
//!
//! What it does: offers a KeyPackage and a route so a member can add it, joins from the Welcome sealed to that route,
//! follows the group's Commits and route changes, reads the messages people write, and writes its own as itself.
//!
//! What it takes on trust: the group it joins is the one the member who added it shows (it keeps no contacts and checks
//! no account chain), and whatever MLS accepts from there. It never answers another service, so two bots cannot talk
//! each other into a loop. It holds no history: a message is handed to the program once.

use super::bot_card;
use super::carriage::{self as cg, DeviceEvidence, FrameBody, Sealed};
use super::carry::CarryEnv;
use super::endpoint::{attest_endpoint_leaf, leaf_attested};
use super::mls::{CryptoEnv, GroupCrypto};
use super::store::GroupCryptoRec;
use super::{GroupError, GroupState, PRINCIPAL_SERVICE, Principal, R, err};
use crate::crypto::binding::Credential;
use crate::crypto::rng::{CryptoRng, RngCore};
use crate::crypto::sig::{DeviceSigner, ROLE_DEVICE, open_envelope};
use crate::crypto::{PROFILE_V1, hex, unhex};
use crate::events;
use crate::route::RoomRouteOffer;
use crate::state::{AppState, SecretHex};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const STATE_VERSION: u32 = 1;
/// The most messages a bot writes to one group in a minute. Under what members accept, so a burst is not half dropped.
pub const SENDS_PER_MINUTE: u32 = 20;
/// Commits kept while an earlier one is still on its way.
const MAX_WAITING: usize = 32;
/// Offers kept while nobody has added the bot yet.
const MAX_OFFERS: usize = 4;

#[derive(Clone, Serialize, Deserialize)]
struct Peer {
    account: String,
    pk: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Room {
    gid: String,
    name: String,
    /// The people's devices, by device id (hex).
    devices: BTreeMap<String, Peer>,
    #[serde(default)]
    waiting: Vec<String>,
    /// (minute, messages sent in it)
    #[serde(default)]
    sent: (u64, u32),
}

#[derive(Serialize, Deserialize)]
struct Stored {
    version: u32,
    service: String,
    endpoint: String,
    ed_seed: SecretHex,
    mldsa_seed: SecretHex,
    engine: GroupCryptoRec,
    carriage: cg::GroupCarriageRec,
    rooms: BTreeMap<String, Room>,
    offers: Vec<String>,
    clock: (u64, u32),
}

/// What the bot's owner signs into its control head and what a link to it names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Identity {
    pub service_id: [u8; 32],
    pub endpoint_id: [u8; 16],
    pub endpoint_key: Vec<u8>,
}

/// What a member needs to add this bot to a group. Good for one group.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offer {
    pub key_package: Vec<u8>,
    pub route: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Heard {
    Joined {
        conversation_id: String,
        name: String,
    },
    /// Words a person wrote. `account` is their AccountID (hex).
    Message {
        conversation_id: String,
        id: String,
        account: String,
        text: String,
        at_ms: u64,
    },
    Removed {
        conversation_id: String,
    },
}

#[derive(Debug, Default)]
pub struct Step {
    pub heard: Vec<Heard>,
    /// Sealed frames to deposit, each at its own entry.
    pub out: Vec<Sealed>,
}

/// What every step takes from the host.
pub struct BotEnv<'a, Rg: RngCore + CryptoRng> {
    pub rng: &'a mut Rg,
    pub now_ms: u64,
    /// Single-use deposit capabilities the host's provider minted for this bot's own mailboxes.
    pub offers: &'a mut Vec<RoomRouteOffer>,
}

pub struct Bot {
    service: [u8; 32],
    endpoint: [u8; 16],
    signer: DeviceSigner,
    engine: Box<dyn GroupCrypto>,
    /// Holds only `group_carriage`: the routes this bot receives on and the ones it sends to.
    app: AppState,
    rooms: BTreeMap<String, Room>,
    offers: Vec<String>,
    clock: (u64, u32),
}

fn secret32(s: &SecretHex) -> R<[u8; 32]> {
    unhex(s)
        .ok()
        .and_then(|b| b.try_into().ok())
        .ok_or(GroupError("record_corrupt"))
}

fn mls<T>(r: super::mls::MlsResult<T>) -> R<T> {
    r.map_err(|e| GroupError(e.0))
}

impl Bot {
    /// A new bot with its own keys. `service_id` is the one its owner's control head names.
    pub fn new<Rg: RngCore + CryptoRng>(rng: &mut Rg, service_id: [u8; 32]) -> R<Self> {
        let mut endpoint = [0u8; 16];
        rng.fill_bytes(&mut endpoint);
        let signer = DeviceSigner::generate(rng);
        let mut engine = crate::engine::group_engine_open(&endpoint, None)?;
        let mut rnd = [0u8; 32];
        rng.fill_bytes(&mut rnd);
        let attestation = attest_endpoint_leaf(&signer, &endpoint, &engine.signature_key(), rnd);
        mls(engine.set_attestation(attestation))?;
        Ok(Bot {
            service: service_id,
            endpoint,
            signer,
            engine,
            app: AppState::default(),
            rooms: BTreeMap::new(),
            offers: Vec::new(),
            clock: (0, 0),
        })
    }

    pub fn load(bytes: &[u8]) -> R<Self> {
        let s: Stored = serde_json::from_slice(bytes).map_err(|_| GroupError("record_corrupt"))?;
        if s.version > STATE_VERSION {
            return err("store_too_new");
        }
        let service = unhex(&s.service)
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or(GroupError("record_corrupt"))?;
        let endpoint: [u8; 16] = unhex(&s.endpoint)
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or(GroupError("record_corrupt"))?;
        let signer = DeviceSigner {
            ed_seed: secret32(&s.ed_seed)?,
            mldsa_seed: secret32(&s.mldsa_seed)?,
        };
        let engine = crate::engine::group_engine_open(&endpoint, Some(&s.engine))?;
        let app = AppState {
            group_carriage: s.carriage,
            ..AppState::default()
        };
        Ok(Bot {
            service,
            endpoint,
            signer,
            engine,
            app,
            rooms: s.rooms,
            offers: s.offers,
            clock: s.clock,
        })
    }

    /// Everything the bot is, its keys included: the host keeps it where only its owner can read it.
    pub fn save(&self) -> Vec<u8> {
        serde_json::to_vec(&Stored {
            version: STATE_VERSION,
            service: hex(&self.service),
            endpoint: hex(&self.endpoint),
            ed_seed: hex(&self.signer.ed_seed).into(),
            mldsa_seed: hex(&self.signer.mldsa_seed).into(),
            engine: GroupCryptoRec::of(&*self.engine),
            carriage: self.app.group_carriage.clone(),
            rooms: self.rooms.clone(),
            offers: self.offers.clone(),
            clock: self.clock,
        })
        .expect("bot state serializes")
    }

    pub fn identity(&self) -> Identity {
        Identity {
            service_id: self.service,
            endpoint_id: self.endpoint,
            endpoint_key: self.signer.public(),
        }
    }

    /// Where the bot's frames arrive: (mailbox hex, Home) of every route it still receives on.
    pub fn mailboxes(&self, now_s: u64) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = self
            .app
            .group_carriage
            .mine
            .values()
            .flatten()
            .filter(|r| r.receiving(now_s))
            .filter_map(|r| Some((r.mailbox.clone(), r.entries.first()?.relay_uri.clone())))
            .collect();
        out.sort();
        out.dedup();
        out
    }

    /// The groups the bot is in: (ConversationID hex, name when it joined).
    pub fn groups(&self) -> Vec<(String, String)> {
        self.rooms
            .iter()
            .map(|(c, r)| (c.clone(), r.name.clone()))
            .collect()
    }

    /// A KeyPackage for crypto profile `profile` and a fresh route, for one member to add the bot with.
    pub fn offer<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        profile: u64,
    ) -> R<Offer> {
        let mut n = [0u8; 8];
        env.rng.fill_bytes(&mut n);
        let room = format!("offer:{}", hex(&n));
        let route = self.mint(env, &room)?;
        let package = mls(self.engine.key_package_for(
            &mut CryptoEnv {
                rng: &mut *env.rng,
                now_ms: env.now_ms,
            },
            profile,
        ))?;
        self.offers.push(room);
        while self.offers.len() > MAX_OFFERS {
            let old = self.offers.remove(0);
            self.app.group_carriage.mine.remove(&old);
        }
        Ok(Offer {
            key_package: package.bytes,
            route,
        })
    }

    /// A card one member adds this bot with (ADR-0444): a fresh offer, the name it shows, signed and sealed for the
    /// bot's BlobStore. Good for one group, for [`bot_card::LIFETIME_S`].
    pub fn card<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        profile: u64,
        name: &str,
    ) -> R<bot_card::SealedCard> {
        let name = bot_card::shown_name(name).ok_or(GroupError("bot_name_invalid"))?;
        let offer = self.offer(env, profile)?;
        let card = bot_card::Card {
            service_id: self.service,
            endpoint_id: self.endpoint,
            endpoint_key: self.signer.public(),
            name,
            key_package: offer.key_package,
            route: offer.route,
            not_after: env.now_ms / 1000 + bot_card::LIFETIME_S,
        };
        let mut rnd = [0u8; 32];
        env.rng.fill_bytes(&mut rnd);
        let signed = card.sign(&self.signer, rnd);
        Ok(bot_card::seal(&signed, env.rng))
    }

    /// Where the blobs of a large frame are, so the host can fetch them before [`Self::receive`].
    pub fn large_ref(&self, now_s: u64, wrapper: &[u8]) -> Option<cg::LargeRef> {
        self.app.carry_large_ref(now_s, wrapper)
    }

    /// One wrapper that arrived at one of the bot's routes. An error changes nothing.
    pub fn receive<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        wrapper: &[u8],
        blobs: Option<&[&[u8]]>,
    ) -> R<Step> {
        let now_s = env.now_ms / 1000;
        let (room, inner) = self.app.carry_open_wrapper(now_s, wrapper)?;
        let mut body = cg::decode_frame(&inner)?;
        if let FrameBody::Large(r) = &body {
            body = r.open(blobs.ok_or(GroupError("large_frame_fetch"))?)?;
        }
        let mut step = Step::default();
        match body {
            FrameBody::Welcome {
                welcome,
                state,
                routes,
                ..
            } => self.join(env, &room, &welcome, &state, &routes, &mut step)?,
            FrameBody::App(ct) => self.message(env.now_ms, &room, &ct, &mut step)?,
            FrameBody::Commit { commit, added, .. } => {
                self.commit(env, &room, commit, &added, &mut step)?
            }
            FrameBody::KeyUpdate { commit, .. } | FrameBody::Recovery { commit, .. } => {
                self.commit(env, &room, commit, &[], &mut step)?
            }
            FrameBody::RouteUpdate { routes } => {
                let devices = self.room(&room)?.devices.clone();
                for record in routes {
                    let Some(dev) = cg::envelope_signer(&record) else {
                        continue;
                    };
                    let Some(peer) = devices.get(&hex(&dev)) else {
                        continue;
                    };
                    let Ok(rec) = cg::RouteRecord::open(&record, &dev, &unhex_r(&peer.pk)?, now_s)
                    else {
                        continue;
                    };
                    // An older record never rolls a route back. The key is the one this bot already holds for the
                    // device, so no credential travels with a new route.
                    let _ = self.app.group_carriage.learn_endpoint(
                        &room,
                        &dev,
                        &rec,
                        &record,
                        &unhex_r(&peer.pk)?,
                    );
                }
            }
            // Everything else the group says is between its people's devices.
            _ => {}
        }
        Ok(step)
    }

    /// Write `text` to a group, as the bot. Returns the message's EventID.
    pub fn send<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        conversation_id: &str,
        text: &str,
    ) -> R<([u8; 16], Vec<Sealed>)> {
        if text.is_empty() || text.len() > 4096 {
            return err("bad_event");
        }
        let minute = env.now_ms / 60_000;
        let room = self
            .rooms
            .get_mut(conversation_id)
            .ok_or(GroupError("not_a_member"))?;
        if room.sent.0 != minute {
            room.sent = (minute, 0);
        }
        if room.sent.1 >= SENDS_PER_MINUTE {
            return err("bot_rate_limited");
        }
        room.sent.1 += 1;
        let gid = unhex_r(&room.gid)?;
        let conv: [u8; 32] = unhex_r(conversation_id)?
            .try_into()
            .map_err(|_| GroupError("record_corrupt"))?;
        let mut event_id = [0u8; 16];
        env.rng.fill_bytes(&mut event_id);
        self.tick((env.now_ms, 0));
        let plain = events::Header {
            event_id,
            conversation_id: conv,
            author_account: self.service,
            author_device: self.endpoint,
            clock: events::Hlc {
                physical_ms: self.clock.0,
                logical: self.clock.1,
            },
            kind: events::K_CREATE,
            body: events::message_create_body(text),
        }
        .encode();
        let plain = events::as_service(&plain, &self.service).ok_or(GroupError("bad_event"))?;
        let ct = mls(self.engine.encrypt_application(
            &mut CryptoEnv {
                rng: &mut *env.rng,
                now_ms: env.now_ms,
            },
            &gid,
            &plain,
        ))?;
        let frame = cg::encode_frame(&FrameBody::App(ct))?;
        Ok((event_id, self.seal_all(env, conversation_id, &frame)?))
    }

    /// Replace routes that are near their end and say so to each group; say again where the bot is when `announce` is
    /// set (the host does that when it starts, so a member who missed it learns it).
    pub fn renew<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        announce: bool,
    ) -> R<Vec<Sealed>> {
        let now_s = env.now_ms / 1000;
        let mut out = vec![];
        let rooms: Vec<String> = self.rooms.keys().cloned().collect();
        for room in rooms {
            let due = self.app.group_carriage.renewal_due(&room, now_s);
            if !due && !announce {
                continue;
            }
            if due {
                self.mint(env, &room)?;
                self.app.group_carriage.retire_older(&room, now_s);
            }
            out.extend(self.say_route(env, &room)?);
        }
        Ok(out)
    }

    fn tick(&mut self, seen: (u64, u32)) {
        self.clock = if seen.0 > self.clock.0 {
            seen
        } else {
            (self.clock.0, self.clock.1.saturating_add(1))
        };
    }

    fn room(&self, room: &str) -> R<&Room> {
        self.rooms.get(room).ok_or(GroupError("not_a_member"))
    }

    fn mint<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        room: &str,
    ) -> R<Vec<u8>> {
        let mut carry = CarryEnv {
            signer: &self.signer,
            device_id: self.endpoint,
            account_id: self.service,
            rng: &mut *env.rng,
            offers: &mut *env.offers,
            now_s: env.now_ms / 1000,
        };
        let signed = self.app.carry_route_mint(&mut carry, room)?;
        // The grants of old routes end by themselves; a bot revokes none.
        self.app.group_carriage.queue_retire.clear();
        Ok(signed)
    }

    /// `frame` to every person's device of the group this bot holds a live route for.
    fn seal_all<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        room: &str,
        frame: &[u8],
    ) -> R<Vec<Sealed>> {
        let now_s = env.now_ms / 1000;
        let mut out = vec![];
        for device in self.room(room)?.devices.keys() {
            let device = unhex_r(device)?;
            let Some(peer) = self.app.group_carriage.peer(room, &device) else {
                continue;
            };
            let Ok(rec) = cg::RouteRecord::open(
                &unhex_r(&peer.record)?,
                &device,
                &unhex_r(&self.room(room)?.devices[&hex(&device)].pk)?,
                now_s,
            ) else {
                continue;
            };
            let (wrapper, entry) = cg::seal_frame(frame, &rec, now_s, env.rng)?;
            out.push(Sealed {
                device,
                wrapper,
                entry,
                own: false,
            });
        }
        Ok(out)
    }

    fn say_route<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        room: &str,
    ) -> R<Vec<Sealed>> {
        let now_s = env.now_ms / 1000;
        let Some(record) = self
            .app
            .group_carriage
            .current(room, now_s)
            .map(|r| r.record.clone())
        else {
            return Ok(vec![]);
        };
        let frame = cg::encode_frame(&FrameBody::RouteUpdate {
            routes: vec![unhex_r(&record)?],
        })?;
        self.seal_all(env, room, &frame)
    }

    fn join<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        offer_room: &str,
        welcome: &[u8],
        state: &[u8],
        routes: &[DeviceEvidence],
        step: &mut Step,
    ) -> R<()> {
        if !self.offers.iter().any(|o| o == offer_room) {
            return err("unsolicited_welcome");
        }
        let now_s = env.now_ms / 1000;
        // Each person's device signs its own credential and route.
        let mut creds: BTreeMap<[u8; 16], (Credential, &DeviceEvidence)> = BTreeMap::new();
        for e in routes {
            let body = cg::envelope_body(&e.credential)?;
            let cred = Credential::from_body(&body).map_err(|_| GroupError("malformed"))?;
            if cred.device_id != e.device {
                return err("malformed");
            }
            open_envelope(
                &e.credential,
                cg::LBL_CREDENTIAL_SIG,
                PROFILE_V1,
                ROLE_DEVICE,
                &e.device,
                &cred.signing_pk,
            )
            .map_err(|_| GroupError("bad_signature"))?;
            creds.insert(e.device, (cred, e));
        }
        let (signer, body) =
            cg::open_state(state, |d| creds.get(d).map(|(c, _)| c.signing_pk.clone()))?;
        let st = GroupState::decode(&body)?;
        let me = Principal {
            kind: PRINCIPAL_SERVICE,
            id: self.service.to_vec(),
        };
        if st.member(&me).is_none() {
            return err("not_a_member");
        }
        let person = |c: &Credential| st.member(&Principal::account(c.account_id.to_vec()));
        if creds.get(&signer).and_then(|(c, _)| person(c)).is_none() {
            return err("non_roster_sender");
        }
        let conv = hex(&st.conversation_id);
        // A person's leaf is heard only when their device key attests it and their account is in the group.
        let mut devices = BTreeMap::new();
        for leaf in mls(self.engine.welcome_endpoints(welcome))? {
            let Ok(id) = <[u8; 16]>::try_from(leaf.device.as_slice()) else {
                continue;
            };
            let Some((cred, _)) = creds.get(&id) else {
                continue;
            };
            if person(cred).is_none()
                || !leaf_attested(
                    &cred.signing_pk,
                    &leaf.device,
                    &leaf.signature_key,
                    &leaf.attestation,
                )
            {
                continue;
            }
            devices.insert(
                hex(&id),
                Peer {
                    account: hex(&cred.account_id),
                    pk: hex(&cred.signing_pk),
                },
            );
        }
        let snapshot = self.engine.snapshot();
        let (gid, info) = mls(self.engine.process_welcome(
            &mut CryptoEnv {
                rng: &mut *env.rng,
                now_ms: env.now_ms,
            },
            welcome,
        ))?;
        if !info.still_member || info.epoch != st.mls_epoch_ref {
            mls(self.engine.restore_snapshot(&snapshot))?;
            return err("welcome_state_mismatch");
        }
        self.offers.retain(|o| o != offer_room);
        self.app.group_carriage.rekey(offer_room, &conv);
        for (id, (_, e)) in &creds {
            let Some(peer) = devices.get(&hex(id)) else {
                continue;
            };
            let pk = unhex_r(&peer.pk)?;
            if let Ok(rec) = cg::RouteRecord::open(&e.route, id, &pk, now_s) {
                let _ = self
                    .app
                    .group_carriage
                    .learn_endpoint(&conv, id, &rec, &e.route, &pk);
            }
        }
        let name = st.profile.name.clone();
        self.rooms.insert(
            conv.clone(),
            Room {
                gid: hex(&gid),
                name: name.clone(),
                devices,
                waiting: vec![],
                sent: (0, 0),
            },
        );
        step.heard.push(Heard::Joined {
            conversation_id: conv.clone(),
            name,
        });
        step.out.extend(self.say_route(env, &conv)?);
        Ok(())
    }

    fn message(&mut self, now_ms: u64, room: &str, ct: &[u8], step: &mut Step) -> R<()> {
        let r = self.room(room)?;
        let gid = unhex_r(&r.gid)?;
        let d = mls(self.engine.decrypt_application(&gid, ct))?;
        // Only people are heard: not another bot, and not a device this bot holds no proof of.
        let Some(peer) = self.room(room)?.devices.get(&hex(&d.sender)).cloned() else {
            return Ok(());
        };
        let Some(ev) = crate::flows::registry()
            .check("ConversationEvent", &d.plaintext, false)
            .ok()
            .and_then(|_| events::parse(&d.plaintext))
        else {
            return Ok(());
        };
        if ev.kind != events::K_CREATE
            || hex(&ev.conversation_id) != room
            || hex(&ev.author_account) != peer.account
            || ev.author_device.as_slice() != d.sender.as_slice()
        {
            return Ok(());
        }
        if ev.clock.physical_ms <= now_ms.saturating_add(crate::crypto::delivery::CLOCK_SKEW * 1000)
        {
            self.tick((ev.clock.physical_ms, ev.clock.logical));
        }
        let Some(text) = ev.body.opt(0).and_then(events::message_text) else {
            return Ok(());
        };
        step.heard.push(Heard::Message {
            conversation_id: room.to_string(),
            id: hex(&ev.event_id),
            account: peer.account,
            text,
            at_ms: ev.clock.physical_ms,
        });
        Ok(())
    }

    fn commit<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut BotEnv<'_, Rg>,
        room: &str,
        commit: Vec<u8>,
        added: &[DeviceEvidence],
        step: &mut Step,
    ) -> R<()> {
        let now_s = env.now_ms / 1000;
        let r = self.room(room)?;
        let gid = unhex_r(&r.gid)?;
        // Devices the Commit adds, to hear them and answer them.
        let mut new = vec![];
        for e in added {
            let Ok(cred) = cg::envelope_body(&e.credential)
                .and_then(|b| Credential::from_body(&b).map_err(|_| GroupError("malformed")))
            else {
                continue;
            };
            if cred.device_id != e.device {
                continue;
            }
            new.push((cred, e));
        }
        let mut waiting = self.room(room)?.waiting.clone();
        waiting.push(hex(&commit));
        let mut advanced = true;
        while advanced {
            advanced = false;
            for i in 0..waiting.len() {
                let bytes = unhex_r(&waiting[i])?;
                let done = self.engine.process_commit(
                    &mut CryptoEnv {
                        rng: &mut *env.rng,
                        now_ms: env.now_ms,
                    },
                    &gid,
                    &bytes,
                );
                let Ok(info) = done else {
                    continue;
                };
                waiting.remove(i);
                advanced = true;
                if !info.still_member {
                    self.rooms.remove(room);
                    self.app.group_carriage.mine.remove(room);
                    self.app.group_carriage.peers.remove(room);
                    step.heard.push(Heard::Removed {
                        conversation_id: room.to_string(),
                    });
                    return Ok(());
                }
                break;
            }
        }
        while waiting.len() > MAX_WAITING {
            waiting.remove(0);
        }
        let members = mls(self.engine.members(&gid))?;
        let leaves: Vec<String> = members.iter().map(|m| hex(m)).collect();
        for (cred, e) in new {
            let id = hex(&e.device);
            let pk = hex(&cred.signing_pk);
            if !leaves.contains(&id) {
                continue;
            }
            if let Ok(rec) = cg::RouteRecord::open(&e.route, &e.device, &cred.signing_pk, now_s) {
                let _ = self.app.group_carriage.learn_endpoint(
                    room,
                    &e.device,
                    &rec,
                    &e.route,
                    &cred.signing_pk,
                );
            }
            if let Some(r) = self.rooms.get_mut(room) {
                r.devices.insert(
                    id,
                    Peer {
                        account: hex(&cred.account_id),
                        pk,
                    },
                );
            }
        }
        if let Some(r) = self.rooms.get_mut(room) {
            r.waiting = waiting;
            r.devices.retain(|d, _| leaves.contains(d));
        }
        Ok(())
    }
}

fn unhex_r(s: &str) -> R<Vec<u8>> {
    unhex(s).map_err(|_| GroupError("record_corrupt"))
}

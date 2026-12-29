// SPDX-License-Identifier: MPL-2.0
//! V1 presentation extensions of a `message.create` (ADR-0148, ADR-0149, ADR-0155): `om.voice-note.v1`,
//! `om.location-card.v1` and `om.link-preview.v1` (ADR-0320). All are non-critical key-23 entries: they only change how an ordinary W0 message is drawn.
//! A value that fails its schema, or whose binding to the message fails, is *ignored* and the plain W0 message renders
//! unchanged; it never rejects the event and never reinterprets the attachment or the text (ADR-0155 section 1).
//!
//! Nothing in them is trusted: the waveform is a bounded hint, the label is sender-authored text, and the point is
//! shown only while the message's currently materialized text carries exactly the canonical `geo:` token of that point.

use crate::crypto::cbor::V;

pub const EXT_VOICE: &str = "om.voice-note.v1";
/// A picture, video or voice note to be opened once (ADR-0400). Critical: an app that does not know it refuses the
/// message rather than keep the file openable.
pub const EXT_VIEW_ONCE: &str = "om.critical.view-once.v1";
/// Another person's signed `ContactCapsule`, shared into a 1:1 chat (CONTACT_SHARING; ADR-0401). The text beside it
/// names them, so an app that does not know this shows that line.
pub const EXT_CONTACT: &str = "om.contact-card.v1";
/// The largest capsule carried.
pub const MAX_CONTACT_BYTES: usize = 16 * 1024;
/// ADR-0435: the sharer\'s signed `ReferralAttestation` beside a contact card (its registry bound is 16 KiB).
pub const EXT_REFERRAL: &str = "om.contact-referral.v1";
pub const MAX_REFERRAL_BYTES: usize = 16 * 1024;
/// A video attachment recorded in the app, shown as a video message (ADR-0402). Its value is the attachment index.
pub const EXT_VIDEO: &str = "om.video-note.v1";
/// A large file sent as several attachments (ADR-0422). Value: {0: total plaintext size}.
pub const EXT_PIECES: &str = "om.file-pieces.v1";

/// A message's stored extensions (hex) say its files are the pieces of one large file (ADR-0422).
pub(crate) fn has_pieces(ext: &str) -> bool {
    crate::crypto::unhex(ext)
        .ok()
        .and_then(|b| parse_extensions(crate::crypto::cbor::decode(&b).ok().as_ref()))
        .is_some_and(|p| p.pieces.is_some())
}
/// The author's own note that a message was forwarded (ADR-0440, ADR-0441; MESSENGER_BASELINE_V1 "Forwarding and
/// provenance"), when the forwarder chose to say so. It may carry the name the original author chose for themselves. It
/// names no source chat, message or account, and proves nothing.
pub const EXT_FORWARDED: &str = "om.forwarded.v1";
/// The author asks that forwards of this message not say their name (ADR-0441). A request an app honours, not a control.
pub const EXT_NO_NAME: &str = "om.no-forward-name.v1";

/// What `om.forwarded.v1` says.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Forwarded {
    /// Whose words these were, as the forwarder says it. Only a name that reads safely (`valid_nickname`) is kept.
    pub from: Option<String>,
}
pub const EXT_LOCATION: &str = "om.location-card.v1";
pub const EXT_LINK: &str = "om.link-preview.v1";
/// A location that follows its sender for a limited time (ADR-0405): on the `message.create` and on every edit that
/// moves or ends it.
pub const EXT_LIVE: &str = "om.live-location.v1";
/// A status (ADR-0405): a short text a person sends to the contacts they pick, gone after a day. It is not shown in
/// the chat; an app that does not know it shows an ordinary message that disappears.
pub const EXT_STATUS: &str = "om.status.v1";

/// How long a live location can be shared (ADR-0405): 15 minutes, 1 hour or 8 hours.
pub const LIVE_DURATIONS_S: [u64; 3] = [900, 3600, 28800];
pub const LIVE_MAX_S: u64 = 28800;
/// How long a status lasts, and how long its text may be.
pub const STATUS_S: u64 = 86400;
pub const STATUS_MAX_CHARS: usize = 500;
/// Clock difference allowed when a receiver bounds a sender's end time.
pub const END_SKEW_S: u64 = 300;

/// Bounds of `LinkPreviewV1Extension` (om-numeric-fields.json, ADR-0320).
pub const LINK_URL_MAX_BYTES: usize = 2048;
pub const LINK_TITLE_MAX_BYTES: usize = 256;
pub const LINK_DESCRIPTION_MAX_BYTES: usize = 512;

pub const WAVEFORM_MIN: usize = 16;
pub const WAVEFORM_MAX: usize = 256;
pub const LABEL_MAX_BYTES: usize = 256;
pub const ACCURACY_MAX_M: u32 = 1_000_000;
const LAT_MAX_E7: i64 = 900_000_000;
const LON_MAX_E7: i64 = 1_800_000_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Voice {
    pub attachment_index: u8,
    pub waveform: Option<Vec<u8>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Location {
    pub lat_e7: i32,
    pub lon_e7: i32,
    pub accuracy_m: Option<u32>,
    pub label: Option<String>,
}

/// A live location as one version of its message states it: when it ends and, while it runs, where the sender was.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Live {
    pub until_s: u64,
    /// `(lat_e7, lon_e7, accuracy_m)`; `None` once the sender ended it.
    pub point: Option<(i32, i32, Option<u32>)>,
}

impl Live {
    pub fn value(&self) -> V {
        let mut m = vec![(0, V::U(self.until_s))];
        if let Some((lat, lon, accuracy)) = self.point {
            m.push((1, V::U((lat as i64 + LAT_MAX_E7) as u64)));
            m.push((2, V::U((lon as i64 + LON_MAX_E7) as u64)));
            if let Some(a) = accuracy {
                m.push((3, V::U(a as u64)));
            }
        }
        V::M(m)
    }
}

/// A sender-built link preview (ADR-0320): built on the sender's device, sealed inside the message, never fetched by a
/// receiver. Every field is untrusted sender text; the card is shown only while the message text carries `url` itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LinkPreview {
    pub url: String,
    pub title: String,
    pub description: Option<String>,
    /// An image attachment of the same create that is the preview's picture (registered now; no client sets it yet).
    pub image_index: Option<u8>,
}

/// The presentation extensions a create carried and that passed their schema (binding checks happen at view time).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Extensions {
    pub voice: Option<Voice>,
    pub location: Option<Location>,
    pub link: Option<LinkPreview>,
    pub view_once: bool,
    pub contact: Option<Vec<u8>>,
    /// A signed `ReferralAttestation` for that card (ADR-0435).
    pub referral: Option<Vec<u8>>,
    pub video: Option<u8>,
    /// The attachments are one file of this many bytes (ADR-0422).
    pub pieces: Option<u64>,
    pub live: Option<Live>,
    /// When a status ends (wall-clock seconds).
    pub status_until_s: Option<u64>,
    /// The author says this message was forwarded (ADR-0440), perhaps from whom (ADR-0441).
    pub forwarded: Option<Forwarded>,
    /// The author asks not to be named when this is forwarded (ADR-0441).
    pub unnamed: bool,
}

// ---------------------------------------------------------------------------------------------- encoding

/// A non-critical extension entry `{0: false, 1: value}`.
fn entry(value: V) -> V {
    V::M(vec![(0, V::Bool(false)), (1, value)])
}

impl Voice {
    pub fn value(&self) -> V {
        let mut m = vec![(0, V::U(self.attachment_index as u64))];
        if let Some(w) = &self.waveform {
            m.push((1, V::B(w.clone())));
        }
        V::M(m)
    }
}

impl LinkPreview {
    pub fn value(&self) -> V {
        let mut m = vec![(0, V::T(self.url.clone())), (1, V::T(self.title.clone()))];
        if let Some(d) = &self.description {
            m.push((2, V::T(d.clone())));
        }
        if let Some(i) = self.image_index {
            m.push((3, V::U(i as u64)));
        }
        V::M(m)
    }
}

impl Location {
    pub fn value(&self) -> V {
        let mut m = vec![
            (0, V::U((self.lat_e7 as i64 + LAT_MAX_E7) as u64)),
            (1, V::U((self.lon_e7 as i64 + LON_MAX_E7) as u64)),
        ];
        if let Some(a) = self.accuracy_m {
            m.push((2, V::U(a as u64)));
        }
        if let Some(l) = &self.label {
            m.push((3, V::T(l.clone())));
        }
        V::M(m)
    }
}

/// The key-23 map for the extensions of a create, or `None` when there are none (key 23 is never empty).
pub fn extensions_value(ext: &Extensions) -> Option<V> {
    let mut m = vec![];
    if let Some(l) = &ext.location {
        m.push((EXT_LOCATION.to_string(), entry(l.value())));
    }
    if let Some(l) = &ext.live {
        m.push((EXT_LIVE.to_string(), entry(l.value())));
    }
    if let Some(u) = ext.status_until_s {
        m.push((EXT_STATUS.to_string(), entry(V::M(vec![(0, V::U(u))]))));
    }
    if let Some(l) = &ext.link {
        m.push((EXT_LINK.to_string(), entry(l.value())));
    }
    if let Some(c) = &ext.contact {
        let value = V::M(vec![(0, V::U(1)), (1, V::B(c.clone()))]);
        m.push((EXT_CONTACT.to_string(), entry(value)));
    }
    if let Some(r) = &ext.referral {
        let value = V::M(vec![(0, V::U(1)), (1, V::B(r.clone()))]);
        m.push((EXT_REFERRAL.to_string(), entry(value)));
    }
    if let Some(i) = ext.video {
        let value = V::M(vec![(0, V::U(u64::from(i)))]);
        m.push((EXT_VIDEO.to_string(), entry(value)));
    }
    if let Some(total) = ext.pieces {
        let value = V::M(vec![(0, V::U(total))]);
        m.push((EXT_PIECES.to_string(), entry(value)));
    }
    if let Some(v) = &ext.voice {
        m.push((EXT_VOICE.to_string(), entry(v.value())));
    }
    if let Some(f) = &ext.forwarded {
        let mut value = vec![(0, V::U(1))];
        if let Some(from) = &f.from {
            value.push((1, V::T(from.clone())));
        }
        m.push((EXT_FORWARDED.to_string(), entry(V::M(value))));
    }
    if ext.unnamed {
        m.push((EXT_NO_NAME.to_string(), no_name_entry()));
    }
    if ext.view_once {
        let value = V::M(vec![(0, V::U(1))]);
        m.push((
            EXT_VIEW_ONCE.to_string(),
            V::M(vec![(0, V::Bool(true)), (1, value)]),
        ));
    }
    (!m.is_empty()).then_some(V::TM(m))
}

fn no_name_entry() -> V {
    entry(V::M(vec![(0, V::U(1))]))
}

/// The key-23 map of a create with the request not to be named added (ADR-0441).
pub(crate) fn ask_unnamed(extensions: Option<V>) -> Option<V> {
    let mut m = match extensions {
        Some(V::TM(m)) => m,
        _ => vec![],
    };
    m.retain(|(id, _)| id != EXT_NO_NAME);
    m.push((EXT_NO_NAME.to_string(), no_name_entry()));
    Some(V::TM(m))
}

/// `{0: 1}`, or `{0: 1, 1: name}`; anything else is not a mark. A name that would not read safely is left out.
fn parse_forwarded(v: &V) -> Option<Forwarded> {
    if *v == V::M(vec![(0, V::U(1))]) {
        return Some(Forwarded::default());
    }
    let from = v.get(1).ok()?.t().ok()?;
    (*v == V::M(vec![(0, V::U(1)), (1, V::T(from.to_string()))])).then(|| Forwarded {
        from: crate::state::valid_nickname(from).then(|| from.to_string()),
    })
}

fn parse_live(v: &V) -> Option<Live> {
    let until_s = v.get(0).ok()?.u().ok()?;
    let point = match (v.opt(1), v.opt(2)) {
        (None, None) => None,
        (Some(lat), Some(lon)) => {
            let lat = i64::try_from(lat.u().ok()?).ok()?;
            let lon = i64::try_from(lon.u().ok()?).ok()?;
            if lat > 2 * LAT_MAX_E7 || lon > 2 * LON_MAX_E7 {
                return None;
            }
            let accuracy = match v.opt(3) {
                None => None,
                Some(a) => Some(
                    u32::try_from(a.u().ok()?)
                        .ok()
                        .filter(|a| (1..=ACCURACY_MAX_M).contains(a))?,
                ),
            };
            Some((
                (lat - LAT_MAX_E7) as i32,
                (lon - LON_MAX_E7) as i32,
                accuracy,
            ))
        }
        _ => return None,
    };
    Some(Live { until_s, point })
}

fn parse_contact(v: &V) -> Option<Vec<u8>> {
    if v.get(0).ok()?.u().ok()? != 1 {
        return None;
    }
    let c = v.get(1).ok()?.b().ok()?;
    (!c.is_empty() && c.len() <= MAX_CONTACT_BYTES).then(|| c.to_vec())
}

fn parse_referral(v: &V) -> Option<Vec<u8>> {
    if v.get(0).ok()?.u().ok()? != 1 {
        return None;
    }
    let c = v.get(1).ok()?.b().ok()?;
    (!c.is_empty() && c.len() <= MAX_REFERRAL_BYTES).then(|| c.to_vec())
}

fn parse_voice(v: &V) -> Option<Voice> {
    let idx = v.get(0).ok()?.u().ok()?;
    if idx > 31 {
        return None;
    }
    let waveform = match v.opt(1) {
        None => None,
        Some(w) => {
            let w = w.b().ok()?;
            if !(WAVEFORM_MIN..=WAVEFORM_MAX).contains(&w.len()) {
                return None;
            }
            Some(w.to_vec())
        }
    };
    Some(Voice {
        attachment_index: idx as u8,
        waveform,
    })
}

/// Sender text for a card: no control characters, trimmed, within `max` bytes; `None` when nothing is left.
pub fn card_text(s: &str, max: usize) -> Option<String> {
    let t: String = s.chars().filter(|c| !c.is_control()).collect();
    let t = t.trim();
    (!t.is_empty() && t.len() <= max).then(|| t.to_string())
}

/// An `http`/`https` URL of bounded length with a host and no whitespace or control characters; the host, lowercased.
pub fn link_host(url: &str) -> Option<String> {
    if url.len() > LINK_URL_MAX_BYTES || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let lower = url.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host_port = authority.rsplit('@').next()?;
    let host = if host_port.starts_with('[') {
        host_port.split(']').next().map(|h| format!("{h}]"))?
    } else {
        host_port.split(':').next()?.to_string()
    };
    (!host.is_empty() && host != "[]").then_some(host)
}

/// Whether `text` carries `url` as a whole whitespace-separated word (ADR-0320: the card follows the text).
pub fn text_carries_url(text: &str, url: &str) -> bool {
    text.split_whitespace().any(|w| w == url)
}

fn parse_link(v: &V) -> Option<LinkPreview> {
    let url = v.get(0).ok()?.t().ok()?;
    link_host(url)?;
    let title = v.get(1).ok()?.t().ok()?;
    if title.is_empty() || title.len() > LINK_TITLE_MAX_BYTES {
        return None;
    }
    let description = match v.opt(2) {
        None => None,
        Some(d) => {
            let d = d.t().ok()?;
            if d.is_empty() || d.len() > LINK_DESCRIPTION_MAX_BYTES {
                return None;
            }
            Some(d)
        }
    };
    let image_index = match v.opt(3) {
        None => None,
        Some(i) => {
            let i = i.u().ok()?;
            if i > 31 {
                return None;
            }
            Some(i as u8)
        }
    };
    Some(LinkPreview {
        url: url.to_string(),
        title: card_text(title, LINK_TITLE_MAX_BYTES)?,
        description: description.and_then(|d| card_text(d, LINK_DESCRIPTION_MAX_BYTES)),
        image_index,
    })
}

fn parse_location(v: &V) -> Option<Location> {
    let lat = v.get(0).ok()?.u().ok()?;
    let lon = v.get(1).ok()?.u().ok()?;
    if lat > 2 * LAT_MAX_E7 as u64 || lon > 2 * LON_MAX_E7 as u64 {
        return None;
    }
    let accuracy_m = match v.opt(2) {
        None => None,
        Some(a) => {
            let a = a.u().ok()?;
            if !(1..=ACCURACY_MAX_M as u64).contains(&a) {
                return None;
            }
            Some(a as u32)
        }
    };
    let label = match v.opt(3) {
        None => None,
        Some(l) => {
            let l = l.t().ok()?;
            if l.is_empty() || l.len() > LABEL_MAX_BYTES {
                return None;
            }
            Some(crate::flows::sanitize_label(l))
        }
    };
    Some(Location {
        lat_e7: (lat as i64 - LAT_MAX_E7) as i32,
        lon_e7: (lon as i64 - LON_MAX_E7) as i32,
        accuracy_m,
        label: label.filter(|l| !l.is_empty()),
    })
}

/// Read the key-23 map of a create. Registered extensions that fail their schema are dropped silently; an entry whose
/// wire criticality is not the registered `false` makes the whole event invalid (`None`), as the W0 registry check already
/// enforces before this runs. Unknown non-critical extensions are ignored (ADR-0155).
pub fn parse_extensions(key23: Option<&V>) -> Option<Extensions> {
    let mut out = Extensions::default();
    let Some(m) = key23 else {
        return Some(out);
    };
    for (id, e) in m.tm().ok()? {
        let critical = match e.get(0).ok()? {
            V::Bool(b) => *b,
            _ => return None,
        };
        let value = e.get(1).ok()?;
        match id.as_str() {
            EXT_VOICE
            | EXT_LOCATION
            | EXT_LINK
            | EXT_CONTACT
            | EXT_REFERRAL
            | EXT_VIDEO
            | EXT_PIECES
            | EXT_LIVE
            | EXT_STATUS
            | EXT_FORWARDED
            | EXT_NO_NAME
            | crate::lists::EXT_LIST
                if critical =>
            {
                return None;
            }
            // Registered critical: the wrong flag or any other value refuses the message.
            EXT_VIEW_ONCE if critical && *value == V::M(vec![(0, V::U(1))]) => out.view_once = true,
            EXT_VIEW_ONCE => return None,
            EXT_VOICE => out.voice = parse_voice(value),
            EXT_LOCATION => out.location = parse_location(value),
            EXT_LINK => out.link = parse_link(value),
            EXT_CONTACT => out.contact = parse_contact(value),
            EXT_REFERRAL => out.referral = parse_referral(value),
            EXT_LIVE => out.live = parse_live(value),
            EXT_STATUS => out.status_until_s = value.get(0).ok().and_then(|v| v.u().ok()),
            EXT_FORWARDED => out.forwarded = parse_forwarded(value),
            EXT_NO_NAME => out.unnamed = *value == V::M(vec![(0, V::U(1))]),
            EXT_PIECES => out.pieces = value.get(0).ok().and_then(|v| v.u().ok()),
            EXT_VIDEO => {
                out.video = (value.get(0).ok())
                    .and_then(|v| v.u().ok())
                    .filter(|i| *i <= 31)
                    .map(|i| i as u8)
            }
            _ if critical => return None, // an unknown critical extension is never half-applied
            _ => {}
        }
    }
    Some(out)
}

// ---------------------------------------------------------------------------------------------- geo token

/// Signed E7 as base-10 degrees with exactly seven fraction digits, no `+`, `-` only for negatives (ADR-0149 section 2).
pub fn fixed7(e7: i64) -> String {
    let sign = if e7 < 0 { "-" } else { "" };
    let a = e7.unsigned_abs();
    format!("{sign}{}.{:07}", a / 10_000_000, a % 10_000_000)
}

/// The canonical token `geo:<lat>,<lon>` of a point.
pub fn geo_token(lat_e7: i32, lon_e7: i32) -> String {
    format!("geo:{},{}", fixed7(lat_e7 as i64), fixed7(lon_e7 as i64))
}

/// Parse `-?\d{1,3}\.\d{7}` at the start of `s`; return the value in E7 and the bytes consumed. Canonical only: the value
/// must render back to exactly the consumed text (no leading zeros, no `-0.0000000`, no `+`).
fn coordinate(s: &[u8]) -> Option<(i64, usize)> {
    let mut i = 0;
    let neg = s.first() == Some(&b'-');
    if neg {
        i += 1;
    }
    let int_start = i;
    while i < s.len() && s[i].is_ascii_digit() {
        i += 1;
    }
    let int_len = i - int_start;
    if !(1..=3).contains(&int_len) || s.get(i) != Some(&b'.') {
        return None;
    }
    let int: i64 = core::str::from_utf8(&s[int_start..i]).ok()?.parse().ok()?;
    i += 1;
    let f_start = i;
    while i < s.len() && s[i].is_ascii_digit() {
        i += 1;
    }
    if i - f_start != 7 {
        return None;
    }
    let frac: i64 = core::str::from_utf8(&s[f_start..i]).ok()?.parse().ok()?;
    let mag = int * 10_000_000 + frac;
    let v = if neg { -mag } else { mag };
    (fixed7(v).as_bytes() == &s[..i]).then_some((v, i))
}

fn token_at(b: &[u8], at: usize) -> Option<(i32, i32)> {
    // Boundary before: `geo:` must not continue a word (`xgeo:` is ordinary text).
    if at > 0 && (b[at - 1].is_ascii_alphanumeric() || b[at - 1] == b'_') {
        return None;
    }
    let rest = &b[at + 4..];
    let (lat, n1) = coordinate(rest)?;
    if rest.get(n1) != Some(&b',') {
        return None;
    }
    let (lon, n2) = coordinate(&rest[n1 + 1..])?;
    if lat.abs() > LAT_MAX_E7 || lon.abs() > LON_MAX_E7 {
        return None;
    }
    // Boundary after: parameters, more digits or a word continuing the token make it a different, non-canonical URI.
    let end = n1 + 1 + n2;
    match rest.get(end) {
        None => {}
        Some(c) if c.is_ascii_alphanumeric() || matches!(c, b'_' | b';' | b'?' | b'-') => {
            return None;
        }
        Some(b'.' | b',') if rest.get(end + 1).is_some_and(|d| d.is_ascii_digit()) => return None,
        Some(_) => {}
    }
    Some((lat as i32, lon as i32))
}

/// Every distinct canonical point named in `text` (ADR-0155 section 3: a fallback must name exactly one).
pub fn canonical_points(text: &str) -> Vec<(i32, i32)> {
    let b = text.as_bytes();
    let mut out: Vec<(i32, i32)> = vec![];
    let mut i = 0;
    while i + 4 <= b.len() {
        if &b[i..i + 4] == b"geo:"
            && let Some(p) = token_at(b, i)
            && !out.contains(&p)
        {
            out.push(p);
        }
        i += 1;
    }
    out
}

/// Does `text` carry the canonical token of exactly this point and of no other point?
pub fn fallback_names_exactly(text: &str, lat_e7: i32, lon_e7: i32) -> bool {
    canonical_points(text) == [(lat_e7, lon_e7)]
}

// ---------------------------------------------------------------------------------------------- bindings

/// A voice note is meaningful only on an audio attachment that carries a duration (ADR-0148 section 3).
/// A video message names a video that says how long it is.
pub fn video_binds(index: u8, attachments: &[crate::attach::AttachmentRef]) -> bool {
    attachments
        .get(index as usize)
        .is_some_and(|a| a.media_type.starts_with("video/") && a.duration_ms.is_some())
}

/// The size of the one file the attachments are pieces of, or `None` when they are not: at least two, one media type and
/// one name, sizes that add up (ADR-0422).
pub fn pieces_size(attachments: &[crate::attach::AttachmentRef]) -> Option<u64> {
    let first = attachments.first()?;
    if attachments.len() < 2
        || attachments
            .iter()
            .any(|a| a.media_type != first.media_type || a.filename != first.filename)
    {
        return None;
    }
    attachments
        .iter()
        .try_fold(0u64, |sum, a| sum.checked_add(a.plaintext_size))
}

pub fn voice_binds(v: &Voice, attachments: &[crate::attach::AttachmentRef]) -> bool {
    attachments
        .get(v.attachment_index as usize)
        .is_some_and(|a| a.media_type.starts_with("audio/") && a.duration_ms.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_previews_follow_adr_0320() {
        assert_eq!(
            link_host("https://Example.org/a?b#c").as_deref(),
            Some("example.org")
        );
        assert_eq!(
            link_host("http://u:p@host.test:8080/x").as_deref(),
            Some("host.test")
        );
        assert_eq!(link_host("https://[::1]:443/").as_deref(), Some("[::1]"));
        for bad in [
            "javascript:alert(1)",
            "ftp://x",
            "https://",
            "https://a b",
            "data:text/html,x",
        ] {
            assert_eq!(link_host(bad), None, "{bad}");
        }
        assert!(text_carries_url(
            "see https://a.test/x now",
            "https://a.test/x"
        ));
        assert!(!text_carries_url(
            "see https://a.test/xy",
            "https://a.test/x"
        ));
        let l = LinkPreview {
            url: "https://a.test/x".into(),
            title: "A title".into(),
            description: Some("More".into()),
            image_index: None,
        };
        let ext = Extensions {
            link: Some(l.clone()),
            ..Default::default()
        };
        let v = extensions_value(&ext).unwrap();
        assert_eq!(parse_extensions(Some(&v)).unwrap().link, Some(l.clone()));
        // a bad value is ignored, never the event; a critical entry is never half-applied
        let bad = V::TM(vec![(
            EXT_LINK.into(),
            entry(V::M(vec![
                (0, V::T("javascript:x".into())),
                (1, V::T("t".into())),
            ])),
        )]);
        assert_eq!(parse_extensions(Some(&bad)).unwrap().link, None);
        let crit = V::TM(vec![(
            EXT_LINK.into(),
            V::M(vec![(0, V::Bool(true)), (1, l.value())]),
        )]);
        assert_eq!(parse_extensions(Some(&crit)), None);
    }

    #[test]
    fn token_rendering_and_parsing_follow_adr_0149() {
        assert_eq!(geo_token(0, 0), "geo:0.0000000,0.0000000");
        assert_eq!(
            geo_token(107_202_000, 1_225_621_000),
            "geo:10.7202000,122.5621000"
        );
        assert_eq!(
            geo_token(-338_688_000, 1_512_093_000),
            "geo:-33.8688000,151.2093000"
        );
        assert_eq!(
            geo_token(-900_000_000, -1_800_000_000),
            "geo:-90.0000000,-180.0000000"
        );
        assert!(fallback_names_exactly(
            "here: geo:10.7202000,122.5621000.",
            107_202_000,
            1_225_621_000
        ));
        assert!(fallback_names_exactly(
            "geo:0.0000000,0.0000000 and again geo:0.0000000,0.0000000",
            0,
            0
        ));
    }

    #[test]
    fn non_canonical_or_ambiguous_fallbacks_do_not_count() {
        let p = (107_202_000, 1_225_621_000);
        let ok = |t: &str| fallback_names_exactly(t, p.0, p.1);
        assert!(!ok("no token"));
        assert!(!ok("geo:10.72020,122.56210"), "wrong precision");
        assert!(!ok("geo:10.7202000,122.5621000;u=30"), "parameters");
        assert!(!ok("geo:10.7202000,122.5621000,5"), "altitude");
        assert!(!ok("xgeo:10.7202000,122.5621000"), "word boundary before");
        assert!(!ok("geo:10.7202000,122.56210001"), "more digits");
        assert!(!ok("geo:+10.7202000,122.5621000"));
        assert!(!ok("geo:010.7202000,122.5621000"), "leading zero");
        assert!(!ok("geo:-0.0000000,0.0000000"));
        assert!(!ok("geo:90.0000001,0.0000000"), "out of range");
        // a second DIFFERENT canonical point makes the card unusable; the same point twice is fine.
        assert!(!ok("geo:10.7202000,122.5621000 or geo:0.0000000,0.0000000"));
        assert!(ok("geo:10.7202000,122.5621000 geo:10.7202000,122.5621000"));
        // a non-canonical second URI is ordinary text.
        assert!(ok("geo:10.7202000,122.5621000 or geo:1.5,2.5"));
    }

    #[test]
    fn extensions_round_trip_and_bad_values_are_ignored() {
        let ext = Extensions {
            forwarded: Some(Forwarded {
                from: Some("Carol".into()),
            }),
            unnamed: true,
            pieces: None,
            view_once: false,
            contact: None,
            referral: None,
            video: None,
            live: None,
            status_until_s: None,
            voice: Some(Voice {
                attachment_index: 0,
                waveform: Some(vec![7; 32]),
            }),
            location: Some(Location {
                lat_e7: -338_688_000,
                lon_e7: 1_512_093_000,
                accuracy_m: Some(25),
                label: Some("Harbour".into()),
            }),
            link: None,
        };
        let v = extensions_value(&ext).unwrap();
        let bytes = crate::crypto::cbor::encode(&v);
        let back = crate::crypto::cbor::decode(&bytes).unwrap();
        assert_eq!(parse_extensions(Some(&back)).unwrap(), ext);

        // schema failures: a 3-sample waveform, an index of 32, coordinates out of range -> ignored, event still valid
        let bad = V::TM(vec![
            (
                EXT_VOICE.into(),
                entry(V::M(vec![(0, V::U(0)), (1, V::B(vec![1; 3]))])),
            ),
            (
                EXT_LOCATION.into(),
                entry(V::M(vec![(0, V::U(2_000_000_000)), (1, V::U(0))])),
            ),
        ]);
        assert_eq!(parse_extensions(Some(&bad)).unwrap(), Extensions::default());
        // criticality is registry-bound: a critical om.voice-note.v1 is not a presentation hint
        let crit = V::TM(vec![(
            EXT_VOICE.into(),
            V::M(vec![(0, V::Bool(true)), (1, V::M(vec![(0, V::U(0))]))]),
        )]);
        assert!(parse_extensions(Some(&crit)).is_none());
        // unknown critical extension fails closed; unknown non-critical is ignored
        let unk = |c| {
            V::TM(vec![(
                "om.future.v9".into(),
                V::M(vec![(0, V::Bool(c)), (1, V::U(1))]),
            )])
        };
        assert!(parse_extensions(Some(&unk(true))).is_none());
        assert_eq!(
            parse_extensions(Some(&unk(false))).unwrap(),
            Extensions::default()
        );
    }
}

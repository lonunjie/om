// SPDX-License-Identifier: MPL-2.0
//! Canonical 1:1 `ConversationEvent`s (object type 10, spec/cddl/events.cddl, EVENT_MODEL.md). An event is not
//! separately signed: the 1:1 session AEAD authenticates it. Its canonical bytes are what the ratchet carries, what
//! dedupe hashes and what multi-device sync and archive will replay, so they are built and checked in one place.

use crate::crypto::cbor::{self, V};
use crate::crypto::sha256;
use crate::state::SecretHex;
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u64 = 1;
pub const KIND_VERSION: u64 = 1;
/// The inner-payload discriminator of an event is its object type (map key 0 = 10).
pub const OBJECT_TYPE: u64 = 10;

pub const K_CREATE: u64 = 1;
pub const K_EDIT: u64 = 2;
pub const K_DELETE: u64 = 3;
pub const K_REACTION: u64 = 4;
pub const K_RECEIPT: u64 = 5;
pub const K_POLL_CREATE: u64 = 8;
pub const K_POLL_VOTE: u64 = 9;
pub const K_POLL_CLOSE: u64 = 10;

/// Bounds of a poll (ADR-0223).
pub const POLL_MIN_OPTIONS: usize = 2;
pub const POLL_MAX_OPTIONS: usize = 12;
pub const POLL_MAX_LABEL: usize = 80;
pub const POLL_MAX_QUESTION: usize = 256;

/// Principal kind 1 = account.
const PRINCIPAL_ACCOUNT: u64 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Hlc {
    pub physical_ms: u64,
    pub logical: u32,
}

impl Hlc {
    /// Next clock value for a local event: strictly after `prev` and not behind the wall clock.
    pub fn next(prev: Hlc, now_ms: u64) -> Hlc {
        if now_ms > prev.physical_ms {
            Hlc {
                physical_ms: now_ms,
                logical: 0,
            }
        } else {
            // A full counter carries into the next millisecond: a clock that stood still would make every later change
            // lose to the earlier one.
            match prev.logical.checked_add(1) {
                Some(logical) => Hlc {
                    physical_ms: prev.physical_ms,
                    logical,
                },
                None => Hlc {
                    physical_ms: prev.physical_ms.saturating_add(1),
                    logical: 0,
                },
            }
        }
    }
}

/// RichTextV1 for plain text: one paragraph block holding one text inline.
pub fn rich_text(text: &str) -> V {
    V::M(vec![
        (0, V::U(1)),
        (
            1,
            V::A(vec![V::M(vec![
                (0, V::U(1)),
                (
                    1,
                    V::A(vec![V::M(vec![(0, V::U(1)), (1, V::T(text.to_string()))])]),
                ),
            ])]),
        ),
    ])
}

/// Plain text of a RichTextV1 value. Only semantic data is read: links and mentions contribute their label text and
/// nothing is ever interpreted as markup. Blocks are joined with newlines.
pub fn plain_text(rt: &V) -> Option<String> {
    plain_text_with_emoji(rt, false)
}

pub(crate) fn message_text(rt: &V) -> Option<String> {
    plain_text_with_emoji(rt, true)
}

fn plain_text_with_emoji(rt: &V, emoji: bool) -> Option<String> {
    let t = read_tree(rt, emoji)?;
    Some(
        match crate::markup::write_back(&t.text, &t.blocks, &t.styles, &t.mentions) {
            Some(w) => w.text,
            None => t.text,
        },
    )
}

/// What a RichTextV1 value says: its words, its blocks, the marks on the words and where its mentions are.
struct Tree {
    text: String,
    blocks: Vec<crate::markup::Block>,
    styles: Vec<crate::markup::Style>,
    mentions: Vec<(usize, usize)>,
}

fn read_tree(rt: &V, emoji: bool) -> Option<Tree> {
    fn inlines(v: &V, out: &mut Tree, n: &mut usize, depth: u32, emoji: bool) -> Option<()> {
        if depth > 6 {
            return None;
        }
        let push = |out: &mut Tree, n: &mut usize, t: &str| {
            out.text.push_str(t);
            *n += t.chars().count();
        };
        for i in v.a().ok()? {
            match i.get(0).ok()?.u().ok()? {
                1 => {
                    let start = *n;
                    push(out, n, i.get(1).ok()?.t().ok()?);
                    for mark in i.opt(2).and_then(|m| m.a().ok()).into_iter().flatten() {
                        let Some(mark) = mark.u().ok().and_then(|m| u8::try_from(m).ok()) else {
                            continue;
                        };
                        // Runs that touch are one span.
                        match out
                            .styles
                            .iter_mut()
                            .find(|s| s.mark == mark && s.end == start)
                        {
                            Some(s) => s.end = *n,
                            None => out.styles.push(crate::markup::Style {
                                start,
                                end: *n,
                                mark,
                            }),
                        }
                    }
                }
                2 => inlines(i.get(4).ok()?, out, n, depth + 1, emoji)?,
                3 => {
                    let start = *n;
                    inlines(i.get(4).ok()?, out, n, depth + 1, emoji)?;
                    out.mentions.push((start, *n));
                }
                4 if emoji => {
                    let asset = i.get(6).ok()?;
                    let label = if asset.opt(12)?.t().ok()? == crate::expressive::WEBP {
                        i.get(1).ok()?
                    } else {
                        asset.get(13).ok()?
                    };
                    push(out, n, label.t().ok()?);
                }
                _ => return None,
            }
        }
        Some(())
    }
    if rt.get(0).ok()?.u().ok()? != 1 {
        return None;
    }
    let mut out = Tree {
        text: String::new(),
        blocks: vec![],
        styles: vec![],
        mentions: vec![],
    };
    let mut n = 0;
    for (k, b) in rt.get(1).ok()?.a().ok()?.iter().enumerate() {
        if k > 0 {
            out.text.push('\n');
            n += 1;
        }
        let start = n;
        let kind = match b.get(0).ok()?.u().ok()? {
            k @ (1 | 2) => {
                inlines(b.get(1).ok()?, &mut out, &mut n, 0, emoji)?;
                if k == 1 {
                    crate::markup::Kind::Paragraph
                } else {
                    crate::markup::Kind::Quote
                }
            }
            3 => {
                let t = b.get(2).ok()?.t().ok()?;
                out.text.push_str(t);
                n += t.chars().count();
                let lang = b.opt(3).and_then(|l| l.t().ok()).map(str::to_string);
                crate::markup::Kind::Code(lang)
            }
            _ => return None,
        };
        out.blocks.push(crate::markup::Block {
            kind,
            start,
            end: n,
        });
    }
    Some(out)
}

/// Whether a message, edit or poll contains a link (ADR-0371): formatted link text, or text with `http://`, `https://`
/// or `www.` in any case. A bare name such as `example.org` is not one.
pub fn has_link(ev: &Event) -> bool {
    fn formatted(v: &V) -> bool {
        match v {
            V::M(m) => {
                let key = |k: u64| m.iter().find(|(x, _)| *x == k).map(|(_, v)| v);
                (key(0) == Some(&V::U(2)) && key(4).is_some())
                    || m.iter().any(|(_, v)| formatted(v))
            }
            V::A(a) => a.iter().any(formatted),
            _ => false,
        }
    }
    let rich = match ev.kind {
        K_CREATE | K_POLL_CREATE => ev.body.opt(0),
        K_EDIT => ev.body.opt(1),
        _ => None,
    };
    rich.is_some_and(|r| formatted(r) || message_text(r).is_some_and(|t| text_has_link(&t)))
        || (ev.kind == K_POLL_CREATE
            && parse_poll_create(&ev.body)
                .is_some_and(|p| p.options.iter().any(|(_, label)| text_has_link(label))))
}

/// The part of [`has_link`] that looks at plain text.
pub fn text_has_link(t: &str) -> bool {
    let t = t.to_lowercase();
    ["http://", "https://", "www."]
        .iter()
        .any(|p| t.contains(p))
}

/// A parsed `PollCreate` body (group.cddl): options are `(option_id, label)`; visibility 1 immediate, 2 after_vote, 3 after_close.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PollSpec {
    pub question: String,
    pub options: Vec<(u8, String)>,
    pub multiple: bool,
    pub max_selections: Option<u8>,
    pub visibility: u8,
}

/// The `PollCreate` body for a validated spec (keys 0 question RichText, 1 options, 2 mode, 3 max_selections, 4 visibility).
pub fn poll_create_body(p: &PollSpec) -> V {
    let mut m = vec![
        (0, rich_text(&p.question)),
        (
            1,
            V::A(
                p.options
                    .iter()
                    .map(|(id, l)| V::M(vec![(0, V::U(u64::from(*id))), (1, V::T(l.clone()))]))
                    .collect(),
            ),
        ),
        (2, V::U(if p.multiple { 2 } else { 1 })),
    ];
    if let Some(n) = p.max_selections {
        m.push((3, V::U(u64::from(n))));
    }
    m.push((4, V::U(u64::from(p.visibility))));
    V::M(m)
}

/// Read a `PollCreate` body under the ADR-0223 bounds; `None` for anything that breaks one (the event is then dropped).
pub fn parse_poll_create(body: &V) -> Option<PollSpec> {
    let question = plain_text(body.get(0).ok()?)?;
    if question.trim().is_empty() || question.chars().count() > POLL_MAX_QUESTION {
        return None;
    }
    let mut options = vec![];
    for o in body.get(1).ok()?.a().ok()? {
        let id = u8::try_from(o.get(0).ok()?.u().ok()?).ok()?;
        let label = o.get(1).ok()?.t().ok()?.to_string();
        if label.trim().is_empty()
            || label.chars().count() > POLL_MAX_LABEL
            || options
                .iter()
                .any(|(i, l): &(u8, String)| *i == id || *l == label)
        {
            return None;
        }
        options.push((id, label));
    }
    if !(POLL_MIN_OPTIONS..=POLL_MAX_OPTIONS).contains(&options.len()) {
        return None;
    }
    let multiple = match body.get(2).ok()?.u().ok()? {
        1 => false,
        2 => true,
        _ => return None,
    };
    let max_selections = match body.opt(3) {
        None => None,
        Some(n) => {
            let n = u8::try_from(n.u().ok()?).ok()?;
            if !multiple || n < 2 || usize::from(n) > options.len() {
                return None;
            }
            Some(n)
        }
    };
    let visibility = u8::try_from(body.get(4).ok()?.u().ok()?)
        .ok()
        .filter(|v| (1..=3).contains(v))?;
    Some(PollSpec {
        question,
        options,
        multiple,
        max_selections,
        visibility,
    })
}

/// The `PollVote` body: the poll's EventID and the chosen option ids (empty takes the vote back).
pub fn poll_vote_body(poll: [u8; 16], selected: &[u8]) -> V {
    V::M(vec![
        (0, V::B(poll.to_vec())),
        (
            1,
            V::A(selected.iter().map(|s| V::U(u64::from(*s))).collect()),
        ),
    ])
}

/// The `PollClose` body.
pub fn poll_close_body(poll: [u8; 16]) -> V {
    V::M(vec![(0, V::B(poll.to_vec()))])
}

/// Most mentioned accounts in one message (`MessageCreate` key 3 is `[1*64 principal-ref]`).
pub const MAX_MENTIONS: usize = 64;

/// One mention inside the plain text of a message: the half-open character range `[start, end)` that is the label, and the
/// mentioned account (ADR-0199).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MentionSpan {
    pub start: usize,
    pub end: usize,
    pub account: [u8; 32],
}

fn principal_ref(account: &[u8; 32]) -> V {
    V::M(vec![
        (0, V::U(PRINCIPAL_ACCOUNT)),
        (1, V::B(account.to_vec())),
    ])
}

fn text_inline(t: &str) -> V {
    V::M(vec![(0, V::U(1)), (1, V::T(t.to_string()))])
}

/// Spans that can be written: non-empty, in bounds (of `text`, by characters), sorted and not overlapping, at most
/// [`MAX_MENTIONS`] of them.
pub fn mention_spans_valid(text: &str, spans: &[MentionSpan]) -> bool {
    let n = text.chars().count();
    let mut at = 0usize;
    spans.len() <= MAX_MENTIONS
        && spans.iter().all(|s| {
            let ok = s.start >= at && s.end > s.start && s.end <= n;
            at = s.end;
            ok
        })
}

/// RichTextV1 for a message as typed: the markers become marks on the text runs (ADR-0413, ADR-0430), `> ` lines a
/// quote block and fenced lines a code block, and each span gets a mention inline whose label is the text it covers, so an older client shows the same words (ADR-0150).
/// `spans` are over `text` as typed. `None` when they are not [`mention_spans_valid`].
pub fn rich_text_with_mentions(text: &str, spans: &[MentionSpan]) -> Option<V> {
    if !mention_spans_valid(text, spans) {
        return None;
    }
    let keep: Vec<(usize, usize)> = spans.iter().map(|s| (s.start, s.end)).collect();
    let parsed = crate::markup::parse(text, &keep);
    let chars: Vec<char> = parsed.plain.chars().collect();
    // Text runs of `a..b`, cut wherever the marks change.
    let runs = |a: usize, b: usize| {
        let mut cuts = vec![a, b];
        cuts.extend(
            parsed
                .styles
                .iter()
                .flat_map(|s| [s.start, s.end])
                .filter(|&c| c > a && c < b),
        );
        cuts.sort_unstable();
        cuts.dedup();
        cuts.windows(2)
            .map(|w| {
                let mut marks: Vec<u8> = parsed
                    .styles
                    .iter()
                    .filter(|s| s.start <= w[0] && s.end >= w[1])
                    .map(|s| s.mark)
                    .collect();
                marks.sort_unstable();
                marks.dedup();
                let mut run = vec![(0, V::U(1)), (1, V::T(chars[w[0]..w[1]].iter().collect()))];
                if !marks.is_empty() {
                    let marks = marks.into_iter().map(|m| V::U(u64::from(m))).collect();
                    run.push((2, V::A(marks)));
                }
                V::M(run)
            })
            .collect::<Vec<V>>()
    };
    // The inlines of the typed characters `a..b`.
    let inlines_of = |a: usize, b: usize| {
        let mut inlines = vec![];
        let mut at = parsed.shift(a);
        for s in spans.iter().filter(|s| s.start >= a && s.end <= b) {
            let (start, end) = (parsed.shift(s.start), parsed.shift(s.end));
            if start > at {
                inlines.extend(runs(at, start));
            }
            inlines.push(V::M(vec![
                (0, V::U(3)),
                (4, V::A(runs(start, end))),
                (5, principal_ref(&s.account)),
            ]));
            at = end;
        }
        if at < parsed.shift(b) {
            inlines.extend(runs(at, parsed.shift(b)));
        }
        if inlines.is_empty() {
            inlines.push(text_inline(""));
        }
        V::M(vec![(0, V::U(1)), (1, V::A(inlines))])
    };
    // A typed list has a paragraph per item (ADR-0150); quotes and code are blocks of their own.
    let blocks = crate::lists::blocks(text, &keep)
        .iter()
        .map(|x| match &x.kind {
            crate::markup::Kind::Paragraph => inlines_of(x.start, x.end),
            crate::markup::Kind::Quote => {
                let mut quote = inlines_of(x.start, x.end);
                if let V::M(m) = &mut quote {
                    m[0] = (0, V::U(2));
                }
                quote
            }
            crate::markup::Kind::Code(lang) => {
                let code = chars[parsed.shift(x.start)..parsed.shift(x.end)]
                    .iter()
                    .collect();
                let mut m = vec![(0, V::U(3)), (2, V::T(code))];
                if let Some(lang) = lang {
                    m.push((3, V::T(lang.clone())));
                }
                V::M(m)
            }
        })
        .collect();
    Some(V::M(vec![(0, V::U(1)), (1, V::A(blocks))]))
}

/// [`rich_text_with_mentions`] without mentions: a message or an edit of one, as typed.
pub fn formatted_text(text: &str) -> V {
    rich_text_with_mentions(text, &[]).unwrap_or_else(|| rich_text(text))
}

/// The mention set (key 3 of `MessageCreate`): each mentioned account once, in byte order.
pub fn mention_set(spans: &[MentionSpan]) -> V {
    let mut a: Vec<[u8; 32]> = spans.iter().map(|s| s.account).collect();
    a.sort();
    a.dedup();
    V::A(a.iter().map(principal_ref).collect())
}

/// The mentions of a received `message.create` body, as spans over [`plain_text`] of its content. The set (key 3) must
/// agree with the inline mentions exactly (MESSENGER_BASELINE_V1: a denormalized index may not disagree with content); if
/// it does not, or a mention is empty, nested, or over the bound, the mentions are ignored and the text is shown as
/// written. Never a reason to refuse the message.
pub fn mention_spans(body: &V) -> Vec<MentionSpan> {
    fn walk(v: &V, pos: &mut usize, out: &mut Vec<MentionSpan>, in_link: bool) -> Option<()> {
        for i in v.a().ok()? {
            match i.get(0).ok()?.u().ok()? {
                1 => *pos += i.get(1).ok()?.t().ok()?.chars().count(),
                4 => {
                    let asset = i.get(6).ok()?;
                    let label = if asset.opt(12)?.t().ok()? == crate::expressive::WEBP {
                        i.get(1).ok()?
                    } else {
                        asset.get(13).ok()?
                    };
                    *pos += label.t().ok()?.chars().count();
                }
                2 => walk(i.get(4).ok()?, pos, out, true)?,
                3 => {
                    if in_link {
                        return None;
                    }
                    let start = *pos;
                    walk(i.get(4).ok()?, pos, out, true)?;
                    let p = i.get(5).ok()?;
                    if p.get(0).ok()?.u().ok()? != PRINCIPAL_ACCOUNT {
                        return None;
                    }
                    out.push(MentionSpan {
                        start,
                        end: *pos,
                        account: p.get(1).ok()?.b32().ok()?,
                    });
                }
                _ => return None,
            }
        }
        Some(())
    }
    let mut out = vec![];
    let mut pos = 0usize;
    let blocks = body
        .opt(0)
        .and_then(|rt| rt.get(1).ok())
        .and_then(|b| b.a().ok());
    let mut ok = true;
    for (n, b) in blocks.into_iter().flatten().enumerate() {
        if n > 0 {
            pos += 1;
        }
        let kind = b.get(0).ok().and_then(|k| k.u().ok());
        let step = match kind {
            Some(1 | 2) => b
                .get(1)
                .ok()
                .and_then(|i| walk(i, &mut pos, &mut out, false)),
            Some(3) => b
                .get(2)
                .ok()
                .and_then(|t| t.t().ok())
                .map(|t| pos += t.chars().count()),
            _ => None,
        };
        if step.is_none() {
            ok = false;
            break;
        }
    }
    let declared: Vec<[u8; 32]> = match body.opt(3) {
        None => vec![],
        Some(a) => a
            .a()
            .ok()
            .map(|a| {
                a.iter()
                    .filter_map(|p| {
                        (p.get(0).ok()?.u().ok()? == PRINCIPAL_ACCOUNT)
                            .then(|| p.get(1).ok()?.b32().ok())
                            .flatten()
                    })
                    .collect()
            })
            .unwrap_or_default(),
    };
    let mut inline: Vec<[u8; 32]> = out.iter().map(|s| s.account).collect();
    inline.sort();
    inline.dedup();
    let mut sorted = declared.clone();
    sorted.sort();
    sorted.dedup();
    if !ok
        || out.len() > MAX_MENTIONS
        || out.iter().any(|s| s.end <= s.start)
        || sorted != inline
        || declared.len() != sorted.len()
    {
        return vec![];
    }
    // As the text is shown: marks written back as markers move the positions (ADR-0413).
    if let Some(t) = body.opt(0).and_then(|rt| read_tree(rt, true))
        && let Some(written) = crate::markup::write_back(&t.text, &t.blocks, &t.styles, &t.mentions)
    {
        for s in &mut out {
            (s.start, s.end) = written.place(s.start, s.end);
        }
    }
    out
}

pub struct Header {
    pub event_id: [u8; 16],
    pub conversation_id: [u8; 32],
    pub author_account: [u8; 32],
    pub author_device: [u8; 16],
    pub clock: Hlc,
    pub kind: u64,
    pub body: V,
}

impl Header {
    /// Canonical W0 bytes. `endpoint_tiebreak` is the authenticated endpoint (device id), per ADR-0121.
    pub fn encode(&self) -> Vec<u8> {
        self.encode_with(None)
    }

    /// As [`Self::encode`], with the key-23 `extensions` map (never empty; `None` omits the key).
    pub fn encode_with(&self, extensions: Option<V>) -> Vec<u8> {
        self.encode_full(extensions, None)
    }

    /// As [`Self::encode_with`], with the key-10 `required_capabilities` set (kinds 15 to 17 carry `["om.group.v1"]`,
    /// ADR-0189 section 1.1). Written in key order, so the bytes stay canonical.
    pub fn encode_full(&self, extensions: Option<V>, required_capabilities: Option<V>) -> Vec<u8> {
        self.encode_expiring(extensions, required_capabilities, None)
    }

    /// As [`Self::encode_full`], with the key-12 `expiry` (absolute wall-clock seconds, the canonical v1 disappearing
    /// timer; EVENT_MODEL "Expiry"). Written in key order between the body (11) and the extensions (23).
    pub fn encode_expiring(
        &self,
        extensions: Option<V>,
        required_capabilities: Option<V>,
        expiry_s: Option<u64>,
    ) -> Vec<u8> {
        let mut m = vec![
            (0, V::U(OBJECT_TYPE)),
            (1, V::U(1)),
            (2, V::U(PROTOCOL_VERSION)),
            (3, V::B(self.event_id.to_vec())),
            (4, V::B(self.conversation_id.to_vec())),
            (
                5,
                V::M(vec![
                    (0, V::U(PRINCIPAL_ACCOUNT)),
                    (1, V::B(self.author_account.to_vec())),
                ]),
            ),
            (6, V::B(self.author_device.to_vec())),
            (
                7,
                V::M(vec![
                    (0, V::U(self.clock.physical_ms)),
                    (1, V::U(self.clock.logical as u64)),
                    (2, V::B(self.author_device.to_vec())),
                ]),
            ),
            (8, V::U(self.kind)),
            (9, V::U(KIND_VERSION)),
        ];
        if let Some(c) = required_capabilities {
            m.push((10, c));
        }
        m.push((11, self.body.clone()));
        if let Some(e) = expiry_s {
            m.push((12, V::U(e)));
        }
        if let Some(x) = extensions {
            m.push((23, x));
        }
        cbor::encode(&V::M(m))
    }
}

/// Principal kind 2 = service.
const PRINCIPAL_SERVICE: u64 = 2;

fn with_keys(v: &V, set: Vec<(u64, V)>, drop: u64) -> Option<V> {
    let mut m: Vec<(u64, V)> = v
        .m()
        .ok()?
        .iter()
        .filter(|(k, _)| *k != drop && !set.iter().any(|(s, _)| s == k))
        .cloned()
        .collect();
    m.extend(set);
    m.sort_by_key(|(k, _)| *k);
    Some(V::M(m))
}

/// The same `message.create`, authored by a service acting for the account (`ServiceRepresentedConversationEvent`,
/// spec/cddl/service.cddl): key 5 the service, key 6 its endpoint, key 13 the account and the grant.
pub(crate) fn as_agent(
    account_event: &[u8],
    service: &[u8; 32],
    endpoint: &[u8; 16],
    grant: &[u8; 32],
) -> Option<Vec<u8>> {
    let v = cbor::decode(account_event).ok()?;
    let account = v.get(5).ok()?.get(1).ok()?.clone();
    let clock = with_keys(v.get(7).ok()?, vec![(2, V::B(endpoint.to_vec()))], u64::MAX)?;
    let digest = V::M(vec![(0, V::U(1)), (1, V::B(grant.to_vec()))]);
    let out = with_keys(
        &v,
        vec![
            (
                5,
                V::M(vec![
                    (0, V::U(PRINCIPAL_SERVICE)),
                    (1, V::B(service.to_vec())),
                ]),
            ),
            (6, V::B(endpoint.to_vec())),
            (7, clock),
            (13, V::M(vec![(0, account), (1, digest)])),
        ],
        u64::MAX,
    )?;
    Some(cbor::encode(&out))
}

/// A received service-authored `message.create` that says it acts for an account.
pub(crate) struct AgentEvent {
    /// The event, with the represented account as `author_account` and the service endpoint as `author_device`, so the
    /// caller's conversation and account checks apply unchanged. The stored digest is of the bytes as received.
    pub(crate) event: Event,
    pub(crate) service: [u8; 32],
    pub(crate) grant: [u8; 32],
}

/// `None` for anything that is not such a create, including every account-authored event.
pub(crate) fn parse_agent(bytes: &[u8]) -> Option<AgentEvent> {
    let v = cbor::decode(bytes).ok()?;
    let principal = v.opt(5)?;
    if principal.get(0).ok()?.u().ok()? != PRINCIPAL_SERVICE
        || v.get(8).ok()?.u().ok()? != K_CREATE
        || om_codec::Registry::w4()
            .check("ConversationEvent", bytes, false)
            .is_err()
    {
        return None;
    }
    let service = principal.get(1).ok()?.b32().ok()?;
    let representation = v.opt(13)?;
    let account = representation.get(0).ok()?.clone();
    let grant = representation.get(1).ok()?.get(1).ok()?.b32().ok()?;
    let as_account = with_keys(
        &v,
        vec![(5, V::M(vec![(0, V::U(PRINCIPAL_ACCOUNT)), (1, account)]))],
        13,
    )?;
    Some(AgentEvent {
        event: parse_value(&as_account, bytes, None)?,
        service,
        grant,
    })
}

/// The same `message.create`, authored by the service itself (ADR-0443): key 5 the service, key 6 its endpoint, no
/// representation. A bot posts as itself and acts for no account.
#[cfg(feature = "scope-engines")]
pub(crate) fn as_service(account_event: &[u8], service: &[u8; 32]) -> Option<Vec<u8>> {
    let v = cbor::decode(account_event).ok()?;
    let principal = V::M(vec![
        (0, V::U(PRINCIPAL_SERVICE)),
        (1, V::B(service.to_vec())),
    ]);
    Some(cbor::encode(&with_keys(
        &v,
        vec![(5, principal)],
        u64::MAX,
    )?))
}

/// A received `message.create` a service authored as itself: the event with the ServiceID in the account position, so
/// the caller's conversation and device checks apply unchanged, and that ServiceID. `None` for anything else, a
/// representation included.
#[cfg(feature = "scope-engines")]
pub(crate) fn parse_service(bytes: &[u8]) -> Option<(Event, [u8; 32])> {
    let v = cbor::decode(bytes).ok()?;
    let principal = v.opt(5)?;
    if principal.get(0).ok()?.u().ok()? != PRINCIPAL_SERVICE
        || v.get(8).ok()?.u().ok()? != K_CREATE
        || v.opt(13).is_some()
        || om_codec::Registry::w4()
            .check("ConversationEvent", bytes, false)
            .is_err()
    {
        return None;
    }
    let service = principal.get(1).ok()?.b32().ok()?;
    let as_account = V::M(vec![
        (0, V::U(PRINCIPAL_ACCOUNT)),
        (1, V::B(service.to_vec())),
    ]);
    let as_account = with_keys(&v, vec![(5, as_account)], u64::MAX)?;
    Some((parse_value(&as_account, bytes, None)?, service))
}

/// `body` of a `message.create` with `expires_after` (key 4): a local bound from receipt that sets no chat timer
/// (EVENT_MODEL "Expiry").
pub fn with_expires_after(body: V, seconds: u64) -> V {
    match body {
        V::M(mut m) => {
            m.push((4, V::U(seconds)));
            m.sort_by_key(|(k, _)| *k);
            V::M(m)
        }
        other => other,
    }
}

pub fn message_create_body(text: &str) -> V {
    V::M(vec![(0, formatted_text(text)), (1, V::A(vec![]))])
}

/// A `message.create` body with optional content and attachment references (inline bytes are never possible: the only
/// carrier of attachment content is an `attachment-ref`).
pub fn message_create_body_with(text: Option<&str>, attachments: Vec<V>) -> V {
    message_create_body_reply(text, attachments, None)
}

/// As [`message_create_body_with`], with `reply_to` (key 2): the EventID of the message this one answers. Keys are
/// written in order (0, 1, 2), so the bytes stay canonical.
pub fn message_create_body_reply(
    text: Option<&str>,
    attachments: Vec<V>,
    reply_to: Option<[u8; 16]>,
) -> V {
    message_create_body_mentions(text, attachments, reply_to, &[])
}

/// As [`message_create_body_reply`], with mentions: the text carries mention inlines and key 3 the set. Spans that are not
/// [`mention_spans_valid`] are left out (the text then goes out plain); callers validate first.
pub fn message_create_body_mentions(
    text: Option<&str>,
    attachments: Vec<V>,
    reply_to: Option<[u8; 16]>,
    mentions: &[MentionSpan],
) -> V {
    let mut m = vec![];
    let mut set = None;
    if let Some(t) = text {
        match rich_text_with_mentions(t, mentions).filter(|_| !mentions.is_empty()) {
            Some(rt) => {
                m.push((0, rt));
                set = Some(mention_set(mentions));
            }
            None => m.push((0, formatted_text(t))),
        }
    }
    m.push((1, V::A(attachments)));
    if let Some(r) = reply_to {
        m.push((2, V::B(r.to_vec())));
    }
    if let Some(s) = set {
        m.push((3, s));
    }
    V::M(m)
}

/// A parsed, structurally valid inbound event. Authorization (author, conversation) is checked by the caller.
#[derive(Clone, Debug)]
pub struct Event {
    pub event_id: [u8; 16],
    pub conversation_id: [u8; 32],
    pub author_account: [u8; 32],
    pub author_device: [u8; 16],
    pub clock: Hlc,
    pub kind: u64,
    pub body: V,
    /// SHA-256 of the exact canonical bytes (equivocation detection).
    pub digest: [u8; 32],
    /// Key 23 as received (registered presentation extensions are read from it by [`crate::present`]).
    pub extensions: Option<V>,
    pub(crate) has_expiry: bool,
    /// Key 12 as received: the sender's absolute expiry in wall-clock seconds.
    pub(crate) expiry_s: Option<u64>,
}

impl Event {
    pub(crate) fn history_retention(&self) -> crate::api::HistoryRetention {
        if self.view_once() {
            crate::api::HistoryRetention::ViewOnce
        } else if self.has_expiry || self.body.opt(4).is_some() {
            crate::api::HistoryRetention::Disappearing
        } else {
            crate::api::HistoryRetention::Ordinary
        }
    }

    /// A message.create marked to be opened once (ADR-0400).
    pub(crate) fn view_once(&self) -> bool {
        self.kind == K_CREATE
            && crate::present::parse_extensions(self.extensions.as_ref())
                .is_some_and(|e| e.view_once)
    }

    /// When a receiver deletes this event's content, in wall-clock seconds: `min(expiry, receipt + expires_after)`
    /// (EVENT_MODEL "Expiry"; ADR-0174 rule 3: `expires_after` counts from `receipt_s`). `None` for ordinary content.
    pub(crate) fn delete_at_s(&self, receipt_s: u64) -> Option<u64> {
        let after = self
            .body
            .opt(4)
            .and_then(|x| x.u().ok())
            .map(|d| receipt_s.saturating_add(d));
        match (self.expiry_s, after) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }
}

pub(crate) fn mutation_target(ev: &Event) -> Option<[u8; 16]> {
    if !matches!(ev.kind, K_EDIT | K_DELETE | K_REACTION) {
        return None;
    }
    ev.body.get(0).ok()?.b().ok()?.try_into().ok()
}

const DANGLING_TTL_MS: u64 = crate::flows::WRAPPER_TTL_S * 1000;
const MAX_DANGLING: usize = 64;
const MAX_DANGLING_PER_CONVERSATION: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum MutationAuth {
    Direct {
        mine: bool,
    },
    Room {
        epoch: u64,
        mine: bool,
        post: bool,
        reply: bool,
        react: bool,
        /// Absent in records written before moderator removal was held.
        #[serde(default)]
        moderate: bool,
        #[serde(default)]
        pin: bool,
        /// The topics the sender moderated (ADR-0434), as their marks.
        #[serde(default)]
        topics: Vec<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct WaitingMutation {
    conversation: String,
    event: [u8; 16],
    target: [u8; 16],
    auth: MutationAuth,
    bytes: Option<SecretHex>,
    seen_at_ms: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct DanglingMutations(Vec<WaitingMutation>);

impl DanglingMutations {
    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub(crate) fn expire(&mut self, now_ms: u64) {
        self.0
            .retain(|m| now_ms.saturating_sub(m.seen_at_ms) < DANGLING_TTL_MS);
    }

    pub(crate) fn hold(
        &mut self,
        conversation: &str,
        target: [u8; 16],
        ev: &Event,
        auth: MutationAuth,
        bytes: &[u8],
        now_ms: u64,
    ) {
        self.expire(now_ms);
        let room = matches!(auth, MutationAuth::Room { .. });
        let same = |entry: &WaitingMutation| {
            entry.conversation == conversation
                && matches!(entry.auth, MutationAuth::Room { .. }) == room
        };
        let encoded = crate::crypto::hex(bytes);
        if let Some(entry) = self
            .0
            .iter_mut()
            .find(|entry| same(entry) && entry.event == ev.event_id)
        {
            if entry.bytes.as_deref().is_some_and(|held| held != encoded) {
                entry.bytes = None;
            }
            return;
        }
        if bytes.len() > 65_536
            || self.0.len() >= MAX_DANGLING
            || self.0.iter().filter(|entry| same(entry)).count() >= MAX_DANGLING_PER_CONVERSATION
        {
            return;
        }
        self.0.push(WaitingMutation {
            conversation: conversation.into(),
            event: ev.event_id,
            target,
            auth,
            bytes: Some(encoded.into()),
            seen_at_ms: now_ms,
        });
    }

    pub(crate) fn take(
        &mut self,
        conversation: &str,
        target: [u8; 16],
        room: bool,
        now_ms: u64,
    ) -> Vec<(Event, MutationAuth)> {
        self.expire(now_ms);
        let mut ready = vec![];
        self.0.retain(|entry| {
            if entry.conversation != conversation
                || entry.target != target
                || matches!(entry.auth, MutationAuth::Room { .. }) != room
            {
                return true;
            }
            if let Some(ev) = entry
                .bytes
                .as_deref()
                .and_then(|b| crate::crypto::unhex(b).ok())
                .and_then(|bytes| {
                    if room {
                        parse(&bytes)
                    } else {
                        // Only previously authenticated, capability-checked mutations enter this journal.
                        crate::expressive::decode_event(&bytes, true).ok()
                    }
                })
            {
                ready.push((ev, entry.auth.clone()));
            }
            false
        });
        ready
    }
}

/// Parse after the W0 registry check has passed. Returns `None` for anything the 1:1 profile does not accept.
pub fn parse(bytes: &[u8]) -> Option<Event> {
    parse_with(bytes, None)
}

/// Parse a relationship-lane event with the exact required capability for its kind.
pub(crate) fn parse_group_lane(bytes: &[u8], capability: &str) -> Option<Event> {
    parse_with(bytes, Some(capability))
}

pub(crate) fn parse_with(bytes: &[u8], capability: Option<&str>) -> Option<Event> {
    let v = cbor::decode(bytes).ok()?;
    parse_value(&v, bytes, capability)
}

pub(crate) fn parse_value(v: &V, bytes: &[u8], capability: Option<&str>) -> Option<Event> {
    if v.get(0).ok()?.u().ok()? != OBJECT_TYPE || v.get(2).ok()?.u().ok()? != PROTOCOL_VERSION {
        return None;
    }
    // A required capability or a kind version this client does not implement is refused, never half-applied. Key 23 is
    // accepted: the W0 registry check has already enforced every registered extension's owner, criticality and size, and
    // `present::parse_extensions` refuses an unknown critical entry (ADR-0155).
    let caps_ok = match v.opt(10) {
        None => capability.is_none(),
        Some(c) => matches!(c.a().ok()?, [x] if Some(x.t().ok()?) == capability),
    };
    if !caps_ok || v.get(9).ok()?.u().ok()? != KIND_VERSION {
        return None;
    }
    let extensions = match v.opt(23) {
        None => None,
        Some(x) => {
            crate::present::parse_extensions(Some(x))?;
            Some(x.clone())
        }
    };
    let principal = v.get(5).ok()?;
    if principal.get(0).ok()?.u().ok()? != PRINCIPAL_ACCOUNT {
        return None;
    }
    let clock = v.get(7).ok()?;
    let device: [u8; 16] = v.get(6).ok()?.b().ok()?.try_into().ok()?;
    // The clock's tiebreak must equal the authenticated endpoint (ADR-0121); it is never authority.
    if clock.get(2).ok()?.b().ok()? != device {
        return None;
    }
    Some(Event {
        event_id: v.get(3).ok()?.b().ok()?.try_into().ok()?,
        conversation_id: v.get(4).ok()?.b32().ok()?,
        author_account: principal.get(1).ok()?.b32().ok()?,
        author_device: device,
        clock: Hlc {
            physical_ms: clock.get(0).ok()?.u().ok()?,
            logical: clock.get(1).ok()?.u32().ok()?,
        },
        kind: v.get(8).ok()?.u().ok()?,
        body: v.get(11).ok()?.clone(),
        digest: sha256(&[bytes]),
        extensions,
        has_expiry: v.opt(12).is_some(),
        expiry_s: v.opt(12).and_then(|x| x.u().ok()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mentions_round_trip_and_disagreeing_sets_are_ignored() {
        let (a, b) = ([1u8; 32], [2u8; 32]);
        let text = "hi @Ann and @Bo!";
        let spans = vec![
            MentionSpan {
                start: 3,
                end: 7,
                account: a,
            },
            MentionSpan {
                start: 12,
                end: 15,
                account: b,
            },
        ];
        let body = message_create_body_mentions(Some(text), vec![], None, &spans);
        assert_eq!(plain_text(body.get(0).unwrap()).as_deref(), Some(text));
        assert_eq!(mention_spans(&body), spans);
        // key 3 lists an account the text does not mention: ignored, text unchanged
        let mut m = match body.clone() {
            V::M(m) => m,
            _ => unreachable!(),
        };
        for (k, v) in m.iter_mut() {
            if *k == 3 {
                *v = V::A(vec![principal_ref(&a)]);
            }
        }
        assert!(mention_spans(&V::M(m)).is_empty());
        // missing set, overlapping and out-of-range spans
        assert!(mention_spans(&message_create_body(text)).is_empty());
        assert!(!mention_spans_valid(
            text,
            &[MentionSpan {
                start: 3,
                end: 20,
                account: a
            }]
        ));
        assert!(!mention_spans_valid(
            text,
            &[spans[1].clone(), spans[0].clone()]
        ));
        assert!(!mention_spans_valid(
            text,
            &[MentionSpan {
                start: 3,
                end: 3,
                account: a
            }]
        ));
        assert_eq!(
            message_create_body_mentions(Some(text), vec![], None, &[]),
            message_create_body(text)
        );
    }

    #[test]
    fn history_projection_identifies_both_expiry_carriers() {
        use crate::api::HistoryRetention::{Disappearing, Ordinary};
        let header = Header {
            event_id: [1; 16],
            conversation_id: [2; 32],
            author_account: [3; 32],
            author_device: [4; 16],
            clock: Hlc {
                physical_ms: 1_790_000_000_000,
                logical: 0,
            },
            kind: K_CREATE,
            body: message_create_body("message"),
        };
        let bytes = header.encode();
        assert_eq!(parse(&bytes).unwrap().history_retention(), Ordinary);
        let V::M(mut event) = cbor::decode(&bytes).unwrap() else {
            unreachable!()
        };
        let (_, V::M(body)) = event.iter_mut().find(|(key, _)| *key == 11).unwrap() else {
            unreachable!()
        };
        body.push((4, V::U(60)));
        assert_eq!(
            parse(&cbor::encode(&V::M(event)))
                .unwrap()
                .history_retention(),
            Disappearing
        );
        let V::M(mut event) = cbor::decode(&bytes).unwrap() else {
            unreachable!()
        };
        event.push((12, V::U(1_790_000_060)));
        assert_eq!(
            parse(&cbor::encode(&V::M(event)))
                .unwrap()
                .history_retention(),
            Disappearing
        );
    }

    #[test]
    fn plain_text_round_trips_and_event_bytes_are_w0_valid() {
        let h = Header {
            event_id: [1; 16],
            conversation_id: [2; 32],
            author_account: [3; 32],
            author_device: [4; 16],
            clock: Hlc {
                physical_ms: 1_790_000_000_000,
                logical: 7,
            },
            kind: K_CREATE,
            body: message_create_body("héllo\nworld"),
        };
        let bytes = h.encode();
        om_codec::Registry::load()
            .check("ConversationEvent", &bytes, false)
            .expect("W0-valid ConversationEvent");
        let e = parse(&bytes).unwrap();
        assert_eq!(e.clock.logical, 7);
        assert_eq!(
            plain_text(e.body.get(0).unwrap()).as_deref(),
            Some("héllo\nworld")
        );
    }

    #[test]
    fn attachments_and_presentation_extensions_are_w0_valid_and_parse() {
        use crate::attach::AttachmentRef;
        use crate::present::{
            Extensions, Location, Voice, extensions_value, geo_token, parse_extensions,
        };
        let r = AttachmentRef {
            blob_id: [5; 32],
            media_type: "audio/ogg".into(),
            plaintext_size: 100,
            ciphertext_digest: [6; 32],
            key: [7; 32],
            locations: vec!["https://home.example/v1/blobs/ab".into()],
            filename: None,
            width: None,
            height: None,
            duration_ms: Some(900),
            read_cap: Some(vec![8; 48]),
        };
        let loc = Location {
            lat_e7: 107_202_000,
            lon_e7: 1_225_621_000,
            accuracy_m: Some(10),
            label: Some("Home".into()),
        };
        let ext = Extensions {
            forwarded: None,
            unnamed: false,
            pieces: None,
            view_once: false,
            contact: None,
            referral: None,
            video: None,
            voice: Some(Voice {
                attachment_index: 0,
                waveform: Some(vec![3; 20]),
            }),
            location: Some(loc.clone()),
            link: None,
            live: None,
            status_until_s: None,
        };
        let text = format!("here {}", geo_token(loc.lat_e7, loc.lon_e7));
        let h = Header {
            event_id: [1; 16],
            conversation_id: [2; 32],
            author_account: [3; 32],
            author_device: [4; 16],
            clock: Hlc {
                physical_ms: 1_790_000_000_000,
                logical: 0,
            },
            kind: K_CREATE,
            body: message_create_body_with(Some(&text), vec![r.to_v()]),
        };
        let bytes = h.encode_with(extensions_value(&ext));
        om_codec::Registry::load()
            .check("ConversationEvent", &bytes, false)
            .expect("W0-valid ConversationEvent with attachment + key 23");
        let e = parse(&bytes).unwrap();
        assert_eq!(parse_extensions(e.extensions.as_ref()).unwrap(), ext);
        let back = AttachmentRef::from_v(&e.body.get(1).unwrap().a().unwrap()[0]).unwrap();
        assert_eq!(back, r);
        // an attachment-only message (no content key) is valid too
        let only = Header {
            body: message_create_body_with(None, vec![r.to_v()]),
            ..h
        }
        .encode();
        om_codec::Registry::load()
            .check("ConversationEvent", &only, false)
            .expect("attachment-only");
    }

    #[test]
    fn hlc_is_monotonic_even_when_the_wall_clock_steps_back() {
        let a = Hlc::next(
            Hlc {
                physical_ms: 0,
                logical: 0,
            },
            100,
        );
        let b = Hlc::next(a, 50);
        let c = Hlc::next(b, 100);
        assert!(a < b && b < c);
        let full = Hlc {
            physical_ms: 100,
            logical: u32::MAX,
        };
        let carried = Hlc::next(full, 100);
        assert!(full < carried && carried < Hlc::next(carried, 100));
    }

    #[test]
    fn quotes_code_and_lists_travel_as_w0_blocks_and_read_back_as_typed() {
        let typed = "> hi @Bob\n- ||one||\n```sh\nrm *x*\n```\n- two `a*b`";
        let span = MentionSpan {
            start: 5,
            end: 9,
            account: [7; 32],
        };
        let body =
            message_create_body_mentions(Some(typed), vec![], None, std::slice::from_ref(&span));
        let rich = body.get(0).unwrap();
        assert_eq!(message_text(rich).unwrap(), typed);
        assert_eq!(mention_spans(&body), [span]);
        let blocks = rich.get(1).unwrap().a().unwrap();
        let kinds: Vec<u64> = blocks
            .iter()
            .map(|b| b.get(0).unwrap().u().unwrap())
            .collect();
        assert_eq!(kinds, [2, 1, 3, 1]);
        assert_eq!(blocks[2].get(2).unwrap().t().unwrap(), "rm *x*");
        assert_eq!(blocks[2].get(3).unwrap().t().unwrap(), "sh");
        let list = crate::lists::annotate(None, typed, &[(5, 9)]);
        let lines: Vec<u32> = crate::lists::read(Some(rich), list.as_ref())
            .iter()
            .map(|l| l.line)
            .collect();
        assert_eq!(lines, [1, 5]);
        let h = Header {
            event_id: [1; 16],
            conversation_id: [2; 32],
            author_account: [3; 32],
            author_device: [4; 16],
            clock: Hlc {
                physical_ms: 1_790_000_000_000,
                logical: 7,
            },
            kind: K_CREATE,
            body,
        };
        om_codec::Registry::load()
            .check("ConversationEvent", &h.encode_with(list), false)
            .expect("W0-valid ConversationEvent");
    }

    #[test]
    fn typed_markers_travel_as_marks_and_read_back_as_typed() {
        let typed = "*hi @Bob*, _now_";
        let span = MentionSpan {
            start: 4,
            end: 8,
            account: [7; 32],
        };
        let body =
            message_create_body_mentions(Some(typed), vec![], None, std::slice::from_ref(&span));
        let content = body.opt(0).unwrap();
        // No marker is on the wire.
        assert!(!format!("{content:?}").contains('*'));
        assert_eq!(message_text(content).unwrap(), typed);
        assert_eq!(mention_spans(&body), [span]);
    }
}

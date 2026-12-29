// SPDX-License-Identifier: MPL-2.0
//! The report a person builds from messages they pick (EVIDENCE_AND_EXTERNAL_REPORTING, ADR-0436).
//!
//! It is read from the same view the chat screen shows, holds only the picked messages, and is never sent by Core: the
//! host saves or shares it where the person chooses. View-once content is never in it, disappearing messages only when
//! the person asks, and a message whose retention this device cannot tell is left out (ADR-0276 item 5). Nothing in it
//! is signed: OM keeps no proof of who wrote a message that someone else could check, so it says so.

use rand_core::{CryptoRng, RngCore};
use serde_json::{Map, Value, json};

use crate::api::{
    AttachmentView, ConversationView, HistoryRetention, PresentationView, ProfileExecutionContext,
    Query, TimelineItem,
};
use crate::engine::Core;
use crate::groups::flow::{GroupMsg, GroupQuery, GroupView};
use crate::host::CoreError;

/// Messages one report holds at most.
pub const MAX_REPORT_MESSAGES: usize = 100;

/// What was left out of a report, by reason.
#[derive(Default)]
struct LeftOut {
    view_once: u32,
    unclassified: u32,
    unavailable: u32,
}

/// One picked message that goes into the report.
struct Picked {
    payload: Map<String, Value>,
    /// The id the attachment API takes, and the files of the message.
    files: Option<(String, Vec<AttachmentView>)>,
    /// `Some` when the files are the pieces of one file (ADR-0422): its whole size.
    pieces: Option<u64>,
}

impl<R: RngCore + CryptoRng> Core<R> {
    pub(crate) fn evidence_package(
        &self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        message_ids: &[String],
        include_disappearing: bool,
        now_ms: u64,
        group: bool,
    ) -> Result<Value, CoreError> {
        if message_ids.is_empty() || message_ids.len() > MAX_REPORT_MESSAGES {
            return Err(CoreError::Invalid("report selection"));
        }
        let mut out = LeftOut::default();
        let mut disappearing = 0u32;
        let (conversation, picked) = if group {
            self.group_evidence(
                ctx,
                conversation_id,
                message_ids,
                include_disappearing,
                now_ms,
                &mut out,
                &mut disappearing,
            )?
        } else {
            self.direct_evidence(
                ctx,
                conversation_id,
                message_ids,
                include_disappearing,
                now_ms,
                &mut out,
                &mut disappearing,
            )?
        };
        let found = picked.len() as u32 + out.view_once + out.unclassified;
        let found = found
            + if include_disappearing {
                0
            } else {
                disappearing
            };
        out.unavailable += (message_ids.len() as u32).saturating_sub(found);

        let mut items = vec![item("conversation", conversation)];
        let mut files = Vec::new();
        for p in picked {
            let mut payload = p.payload;
            if let Some((api_id, list)) = p.files {
                let at = items.len();
                let entries: Vec<(u32, u32, &AttachmentView, u64)> = match (p.pieces, list.first())
                {
                    (Some(size), Some(first)) => {
                        vec![(first.index, list.len() as u32, first, size)]
                    }
                    _ => list.iter().map(|a| (a.index, 1, a, a.size)).collect(),
                };
                let mut listed = Vec::new();
                for (index, count, a, size) in entries {
                    listed.push(
                        json!({ "name": a.filename, "media_type": a.media_type, "size": size }),
                    );
                    files.push(json!({
                        "item": at, "messageId": api_id, "index": index, "count": count,
                        "name": a.filename, "mediaType": a.media_type, "size": size,
                    }));
                }
                if !listed.is_empty() {
                    payload.insert("attachments".into(), Value::Array(listed));
                }
            }
            items.push(item("message", Value::Object(payload)));
        }
        let created_at = rfc3339(now_ms);
        let digest = crate::crypto::sha256(&[
            b"om.evidence-package.v1",
            created_at.as_bytes(),
            Value::Array(items.clone()).to_string().as_bytes(),
        ]);
        Ok(json!({
            "package": {
                "version": 1,
                "package_id": crate::crypto::hex(&digest[..16]),
                "created_at": created_at,
                "items": items,
                "signatures": [],
            },
            "files": files,
            "disappearing": disappearing,
            "leftOut": {
                "viewOnce": out.view_once,
                "disappearing": if include_disappearing { 0 } else { disappearing },
                "unclassified": out.unclassified,
                "unavailable": out.unavailable,
            },
        }))
    }

    #[allow(clippy::too_many_arguments)]
    fn direct_evidence(
        &self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        message_ids: &[String],
        include_disappearing: bool,
        now_ms: u64,
        out: &mut LeftOut,
        disappearing: &mut u32,
    ) -> Result<(Value, Vec<Picked>), CoreError> {
        let view: ConversationView =
            serde_json::from_value(self.query(&Query::GetConversationView {
                ctx: ctx.clone(),
                conversation_id: conversation_id.to_string(),
            })?)
            .map_err(|_| CoreError::Invalid("report view"))?;
        let name = view.summary.display_name.clone();
        let mut conversation = json!({ "type": "direct", "name": name });
        if let Some(account) = &view.summary.peer_account {
            conversation["other_account"] = json!(account);
        }
        let mut picked = Vec::new();
        for entry in view.timeline {
            let (id, mine, text, sent_at, retention, expires_at, files, presentation, once) =
                match &entry {
                    TimelineItem::Outgoing {
                        message_id,
                        text,
                        sent_at,
                        retention,
                        expires_at,
                        attachments,
                        presentation,
                        view_once,
                        ..
                    } => (
                        message_id,
                        true,
                        text,
                        *sent_at,
                        *retention,
                        *expires_at,
                        attachments,
                        presentation,
                        view_once.is_some(),
                    ),
                    TimelineItem::Incoming {
                        message_id,
                        text,
                        sent_at,
                        retention,
                        expires_at,
                        attachments,
                        presentation,
                        view_once,
                        ..
                    } => (
                        message_id,
                        false,
                        text,
                        *sent_at,
                        *retention,
                        *expires_at,
                        attachments,
                        presentation,
                        view_once.is_some(),
                    ),
                };
            if !message_ids.contains(id) || expires_at.is_some_and(|t| t <= now_ms) {
                continue;
            }
            if once || retention == Some(HistoryRetention::ViewOnce) {
                out.view_once += 1;
                continue;
            }
            if expires_at.is_some() || retention == Some(HistoryRetention::Disappearing) {
                *disappearing += 1;
                if !include_disappearing {
                    continue;
                }
            } else if retention.is_none() {
                out.unclassified += 1;
                continue;
            }
            let mut payload = Map::new();
            payload.insert("id".into(), json!(id));
            payload.insert("from_me".into(), json!(mine));
            if !mine {
                payload.insert("from_name".into(), json!(name));
                if let Some(account) = &view.summary.peer_account {
                    payload.insert("from_account".into(), json!(account));
                }
            }
            payload.insert("sent_at".into(), json!(rfc3339(sent_at)));
            payload.insert("text".into(), json!(text));
            match &entry {
                TimelineItem::Outgoing {
                    edited,
                    by_agent,
                    reply,
                    delivery,
                    ..
                } => {
                    flags(
                        &mut payload,
                        *edited,
                        *by_agent,
                        reply.as_ref().map(|r| r.message_id.as_str()),
                    );
                    if matches!(delivery, crate::api::DeliveryState::Rejected { .. }) {
                        payload.insert("not_sent".into(), json!(true));
                    }
                }
                TimelineItem::Incoming {
                    edited,
                    by_agent,
                    reply,
                    ..
                } => {
                    flags(
                        &mut payload,
                        *edited,
                        *by_agent,
                        reply.as_ref().map(|r| r.message_id.as_str()),
                    );
                }
            }
            let pieces = shown(&mut payload, presentation.as_ref());
            picked.push(Picked {
                payload,
                files: (!files.is_empty()).then(|| (id.clone(), files.clone())),
                pieces,
            });
        }
        Ok((conversation, picked))
    }

    #[allow(clippy::too_many_arguments)]
    fn group_evidence(
        &self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        message_ids: &[String],
        include_disappearing: bool,
        now_ms: u64,
        out: &mut LeftOut,
        disappearing: &mut u32,
    ) -> Result<(Value, Vec<Picked>), CoreError> {
        let id = crate::crypto::unhex(conversation_id).map_err(|_| CoreError::Invalid("group"))?;
        let detail = match self.group_query(
            ctx,
            GroupQuery::Group {
                conversation_id: id.clone(),
            },
        )? {
            Ok(GroupView::Group(detail)) => detail,
            _ => return Err(CoreError::NotFound("conversation")),
        };
        let messages: Vec<GroupMsg> = match self.group_query(
            ctx,
            GroupQuery::Messages {
                conversation_id: id,
            },
        )? {
            Ok(GroupView::Messages(messages)) => messages,
            _ => return Err(CoreError::NotFound("conversation")),
        };
        let name_of = |account: &str| {
            detail
                .people
                .iter()
                .find(|p| p.account == account)
                .and_then(|p| p.display.clone())
                .or_else(|| {
                    detail
                        .former
                        .iter()
                        .find(|p| p.account == account)
                        .and_then(|p| p.display.clone())
                })
        };
        let mut picked = Vec::new();
        for m in messages {
            if !message_ids.contains(&m.id) || m.redacted {
                continue;
            }
            let expires = (m.expires_at_s > 0).then(|| m.expires_at_s.saturating_mul(1000));
            if expires.is_some_and(|t| t <= now_ms) {
                continue;
            }
            if m.view_once.is_some() {
                out.view_once += 1;
                continue;
            }
            if expires.is_some() {
                *disappearing += 1;
                if !include_disappearing {
                    continue;
                }
            }
            let mut payload = Map::new();
            payload.insert("id".into(), json!(m.id));
            payload.insert("from_me".into(), json!(m.outgoing));
            if !m.outgoing {
                if let Some(n) = name_of(&m.sender_account) {
                    payload.insert("from_name".into(), json!(n));
                }
                payload.insert("from_account".into(), json!(m.sender_account));
                payload.insert("from_device".into(), json!(m.sender_device));
            }
            payload.insert("sent_at".into(), json!(rfc3339(m.at_ms)));
            payload.insert("text".into(), json!(m.text));
            flags(&mut payload, m.edited, m.agent == 1, m.reply_to.as_deref());
            if m.not_sent {
                payload.insert("not_sent".into(), json!(true));
            }
            if let Some(poll) = &m.poll_view {
                let options: Vec<&str> = poll
                    .options
                    .iter()
                    .map(|(_, label, _)| label.as_str())
                    .collect();
                payload.insert("poll_options".into(), json!(options));
            }
            let pieces = shown(&mut payload, m.presentation.as_ref());
            picked.push(Picked {
                payload,
                files: m.attachment_view,
                pieces,
            });
        }
        let conversation = json!({ "type": "group", "name": detail.summary.name });
        Ok((conversation, picked))
    }
}

/// Each item says what it rests on: this device's own copy, which nobody else can check.
fn item(kind: &str, payload: Value) -> Value {
    json!({
        "kind": kind,
        "payload": payload,
        "verification_context": { "basis": "held_by_reporter", "independently_verifiable": false },
    })
}

fn flags(payload: &mut Map<String, Value>, edited: bool, by_agent: bool, reply_to: Option<&str>) {
    if edited {
        payload.insert("edited".into(), json!(true));
    }
    if by_agent {
        payload.insert("sent_by_agent".into(), json!(true));
    }
    if let Some(r) = reply_to {
        payload.insert("reply_to".into(), json!(r));
    }
}

/// What a message shows besides its text; the answer is the whole size when its attachments are one file in pieces.
fn shown(payload: &mut Map<String, Value>, presentation: Option<&PresentationView>) -> Option<u64> {
    let p = presentation?;
    if p.voice_note.is_some() {
        payload.insert("voice_note".into(), json!(true));
    }
    if p.video_note.is_some() {
        payload.insert("video_note".into(), json!(true));
    }
    let point = p
        .location_card
        .as_ref()
        .or_else(|| p.live_location.as_ref().and_then(|l| l.point.as_ref()));
    if let Some(l) = point {
        payload.insert("location".into(), json!({ "geo": l.geo, "label": l.label }));
    }
    if let Some(c) = &p.contact_card {
        payload.insert("shared_contact".into(), json!(c.name));
    }
    if let Some(l) = &p.link_preview {
        payload.insert("link".into(), json!({ "url": l.url, "title": l.title }));
    }
    p.file_pieces.as_ref().map(|f| f.size)
}

/// Wall-clock milliseconds as `YYYY-MM-DDTHH:MM:SSZ`.
fn rfc3339(ms: u64) -> String {
    let secs = ms / 1000;
    let (days, rest) = (secs / 86_400, secs % 86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm, for days at or after it).
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z % 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

#[cfg(test)]
mod tests {
    use super::rfc3339;

    #[test]
    fn dates_read_as_utc() {
        assert_eq!(rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339(1_709_164_800_000), "2024-02-29T00:00:00Z");
        assert_eq!(rfc3339(1_798_761_599_999), "2026-12-31T23:59:59Z");
    }
}

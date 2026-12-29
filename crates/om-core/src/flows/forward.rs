// SPDX-License-Identifier: MPL-2.0
//! Forwarding (MESSENGER_BASELINE_V1 "Forwarding and provenance"; EVENT_MODEL "Forwarding is new authorship"; ADR-0315,
//! ADR-0410, ADR-0441). A forward is a new message of ours: the source's words and files, and nothing that names the
//! source chat, message or account. When the person chooses, it says the name the original author chose for themselves,
//! unless that author asked not to be named. Files are never passed on by reference. Each one is opened from the bytes its own message committed
//! to and sealed again for the new message, with a fresh BlobID, key and capabilities.

use super::*;
use crate::attach::{AttachError, Meta};
use crate::host::BlobLimits;
use crate::present::{self, Extensions, Forwarded};

/// What a message that may be forwarded holds.
pub(crate) struct ForwardSource {
    text: String,
    files: Vec<AttachRec>,
    /// Only how a file is shown (a voice note, a video message), bound to `files` by index.
    ext: Extensions,
    /// Whose words a marked copy says these are (ADR-0441); `None` when the author is not named.
    from: Option<String>,
}

/// Who wrote a source message, as far as naming them goes.
enum Author {
    Me,
    Them {
        /// The name they chose for themselves (never our nickname for them).
        name: Option<String>,
        /// Their latest message in the source chat asks not to be named.
        asked: bool,
    },
}

/// Does a stored message ask that forwards not name its author?
fn asks(ext: Option<&str>) -> bool {
    ext.and_then(parsed).is_some_and(|p| p.unnamed)
}

fn parsed(ext: &str) -> Option<Extensions> {
    present::parse_extensions(Some(&cbor::decode(&unhex(ext).ok()?).ok()?))
}

/// The name a contact chose for themselves, when they gave one.
fn own_name(rel: &crate::state::Relationship) -> Option<String> {
    let name = rel.display_name.as_str();
    (name != UNNAMED_CONTACT && crate::state::valid_nickname(name)).then(|| name.to_string())
}

/// The presentation a copy keeps: that a file is a voice note or a video message. Anything else (a place, a link card, a
/// sticker, a contact card, something this build does not know) refuses the forward rather than sending a changed message.
fn carried(ext: Option<&str>, files: &[AttachRec]) -> Option<Extensions> {
    let Some(ext) = ext else {
        return Some(Extensions::default());
    };
    let value = cbor::decode(&unhex(ext).ok()?).ok()?;
    let known = value.tm().ok()?.iter().all(|(id, _)| {
        id == present::EXT_VOICE
            || id == present::EXT_VIDEO
            || id == present::EXT_PIECES
            || id == present::EXT_FORWARDED
            || id == present::EXT_NO_NAME
    });
    if !known {
        return None;
    }
    let parsed = present::parse_extensions(Some(&value))?;
    let refs: Vec<_> = files.iter().filter_map(rec_ref).collect();
    let whole = refs.len() == files.len();
    Some(Extensions {
        voice: parsed
            .voice
            .filter(|v| whole && present::voice_binds(v, &refs)),
        video: parsed
            .video
            .filter(|i| whole && present::video_binds(*i, &refs)),
        pieces: parsed
            .pieces
            .filter(|total| whole && present::pieces_size(&refs) == Some(*total)),
        ..Default::default()
    })
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// The name a marked copy of a message may say (ADR-0441). A message that was itself forwarded keeps what it says,
    /// named or not, so the first author stays the one named and the person in between never takes their place. An
    /// edit ends that: the words are then the editor's.
    fn original_name(&self, ext: Option<&str>, edited: bool, author: Author) -> Option<String> {
        let own = ext.and_then(parsed).unwrap_or_default();
        if let Some(mark) = own.forwarded.filter(|_| !edited) {
            return mark.from;
        }
        match author {
            Author::Me => {
                let label = self.st.app.label.as_str();
                (!self.st.app.asks_unnamed() && crate::state::valid_nickname(label))
                    .then(|| label.to_string())
            }
            Author::Them { name, asked } => name.filter(|_| !asked && !own.unnamed),
        }
    }

    /// The shown message `message_id` of `conv`, if it may be forwarded. A deleted, removed, hidden or unknown one is
    /// `NotFound`. A disappearing or view-once message never outlives its own terms in another chat, and a poll, a
    /// sticker, a place or a file offered directly is `Invalid`.
    fn forward_source(&self, conv: &str, message_id: &str) -> Result<ForwardSource, RejectReason> {
        let app = &self.st.app;
        let (text, files, ext, from) = if app.groups.contains_key(conv) {
            let m = app
                .group_msgs
                .get(conv)
                .and_then(|log| {
                    log.iter()
                        .find(|m| m.id == message_id && !m.deleted && !m.redacted)
                })
                .ok_or(RejectReason::NotFound)?;
            if m.poll.is_some() || m.expires_at_s != 0 || m.view_once.is_some() {
                return Err(RejectReason::Invalid);
            }
            let held = app
                .group_attachments
                .get(conv)
                .and_then(|a| a.get(message_id));
            let ext = held.and_then(|a| a.extension.clone());
            let author = if m.outgoing {
                Author::Me
            } else {
                let latest = app.group_msgs.get(conv).and_then(|log| {
                    (log.iter().rev()).find(|x| x.sender_account == m.sender_account && !x.deleted)
                });
                let asked = latest.is_some_and(|x| {
                    let held = app.group_attachments.get(conv).and_then(|a| a.get(&x.id));
                    asks(held.and_then(|a| a.extension.as_deref()))
                });
                Author::Them {
                    name: app.group_contact(&m.sender_account).and_then(own_name),
                    asked,
                }
            };
            let from = self.original_name(ext.as_deref(), m.edited, author);
            (
                m.text.clone(),
                held.map(|a| a.files().cloned().collect::<Vec<_>>())
                    .unwrap_or_default(),
                ext,
                from,
            )
        } else {
            let rel = app.relationships.get(conv).ok_or(RejectReason::NotFound)?;
            let m = (rel.messages.iter())
                .find(|m| m.id == message_id && !m.lane && !m.deleted)
                .ok_or(RejectReason::NotFound)?;
            if m.social.expires_at_s != 0
                || !m.social.inline_assets.is_empty()
                || matches!(
                    m.social.retention,
                    Some(HistoryRetention::Disappearing | HistoryRetention::ViewOnce)
                )
            {
                return Err(RejectReason::Invalid);
            }
            let author = if m.outgoing {
                Author::Me
            } else {
                let latest =
                    (rel.messages.iter().rev()).find(|x| !x.outgoing && !x.lane && !x.deleted);
                Author::Them {
                    name: own_name(rel),
                    asked: latest.is_some_and(|x| asks(x.ext.as_deref())),
                }
            };
            let from = self.original_name(m.ext.as_deref(), m.social.edited, author);
            (m.text.clone(), m.attachments.clone(), m.ext.clone(), from)
        };
        let ext = carried(ext.as_deref(), &files).ok_or(RejectReason::Invalid)?;
        let sendable = files.iter().all(|a| {
            !a.direct
                && rec_ref(a).is_some_and(|r| r.media_type != crate::expressive::PACK_MEDIA_TYPE)
        });
        if !sendable || (files.is_empty() && text.trim().is_empty()) {
            return Err(RejectReason::Invalid);
        }
        Ok(ForwardSource {
            text,
            files,
            ext,
            from,
        })
    }

    /// Open file `index` of a forwardable message from its fetched `ciphertext` and seal it again for a new message. The
    /// plaintext never leaves Core. The result is named by the `ForwardMessage` intent that follows.
    pub fn prepare_forward(
        &mut self,
        limits: Option<BlobLimits>,
        conv: &str,
        message_id: &str,
        index: usize,
        ciphertext: &[u8],
    ) -> Result<PreparedAttachment, AttachError> {
        let source = self.forward_source(conv, message_id).map_err(|r| match r {
            RejectReason::NotFound => AttachError::NotFound,
            _ => AttachError::Invalid,
        })?;
        let r = source
            .files
            .get(index)
            .and_then(rec_ref)
            .ok_or(AttachError::NotFound)?;
        let plaintext = zeroize::Zeroizing::new(r.open(ciphertext)?);
        let prepared = self.prepare_attachment(
            limits,
            &plaintext,
            Meta {
                media_type: r.media_type.clone(),
                filename: r.filename.clone(),
                width: r.width,
                height: r.height,
                duration_ms: r.duration_ms,
                piece: false,
            },
        )?;
        if let Some(p) = self.st.app.prepared.get_mut(&prepared.blob_id) {
            p.forward_of = Some((conv.to_owned(), message_id.to_owned(), index as u8));
        }
        Ok(prepared)
    }

    /// Send a shown message into another chat. `copies` are the files sealed again by [`Tx::prepare_forward`], one for each
    /// file of the source and in its order; anything else is refused, so a forward can never carry another file.
    pub(super) fn forward_message(
        &mut self,
        op: &OperationId,
        source_conv: &str,
        message_id: &str,
        conv: &str,
        copies: &[String],
        marked: bool,
    ) -> Result<(), CoreError> {
        let kind = "ForwardMessage";
        let refuse = |s: &mut Self, reason| {
            s.record(op, kind, OutcomeClass::Rejected { reason }, None);
            Ok(())
        };
        let source = match self.forward_source(source_conv, message_id) {
            Ok(source) => source,
            Err(reason) => return refuse(self, reason),
        };
        let own_copies = copies.len() == source.files.len()
            && copies.iter().enumerate().all(|(i, id)| {
                self.st.app.prepared.get(id).is_some_and(|p| {
                    p.forward_of.as_ref().is_some_and(|(c, m, n)| {
                        c == source_conv && m == message_id && *n as usize == i
                    })
                })
            });
        if !own_copies {
            return refuse(self, RejectReason::Invalid);
        }
        // The mark is the forwarder's own, chosen for this copy: the source's is never passed on by itself.
        let mark = marked.then(|| Forwarded {
            from: source.from.clone(),
        });
        if source.files.is_empty() {
            let ext = mark.map(|forwarded| Extensions {
                forwarded: Some(forwarded),
                ..Default::default()
            });
            if self.st.app.groups.contains_key(conv) {
                return self.send_room_text(
                    op,
                    kind,
                    conv,
                    &source.text,
                    (None, None, None),
                    &[],
                    ext.as_ref().and_then(present::extensions_value),
                    false,
                );
            }
            return self.compose(op, kind, conv, Some(&source.text), vec![], ext, None, &[]);
        }
        let inputs: Vec<AttachmentInput> = copies
            .iter()
            .enumerate()
            .map(|(i, id)| AttachmentInput {
                blob_id: id.clone(),
                voice_note: source
                    .ext
                    .voice
                    .as_ref()
                    .filter(|v| v.attachment_index as usize == i)
                    .map(|v| VoiceNoteInput {
                        waveform: v.waveform.as_deref().map(hex),
                    }),
                video_note: source.ext.video.is_some_and(|v| v as usize == i),
                piece: source.ext.pieces.is_some(),
            })
            .collect();
        let at = (None, None, None);
        self.send_attachments(op, conv, &source.text, &inputs, at, kind, mark)
    }
}

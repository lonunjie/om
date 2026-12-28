// SPDX-License-Identifier: MPL-2.0
//! Lists as people type them: `- item` and `1. item`, two spaces for each level down (`om.rich-list.v1`, ADR-0150). A
//! list line goes out as its own paragraph block whose text keeps the typed prefix, so an app that knows no lists shows
//! the same words; the non-critical extension says which blocks are items. A reader checks every annotation against that
//! prefix and ignores the whole list on any mismatch (ADR-0151, ADR-0155).

use serde::{Deserialize, Serialize};

use crate::crypto::cbor::V;
use crate::markup::Kind;

pub const EXT_LIST: &str = "om.rich-list.v1";
const MAX_ITEMS: usize = 256;
const MAX_DEPTH: u8 = 3;

/// One item as it lies in the shown text: the lines it covers, how deep it is and, when numbered, its number.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListLine {
    /// The first line of the text it covers, counted from 0.
    pub line: u32,
    /// How many lines it covers; more than 1 only from another app.
    pub lines: u32,
    pub depth: u8,
    /// Absent for a bulleted item.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ordinal: Option<u16>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Item {
    pub depth: u8,
    pub ordinal: Option<u16>,
}

/// A block of a typed message: its kind, the characters of the typed text it holds (no closing line break) and, for a
/// paragraph that is a list item, which one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Block {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
    pub item: Option<Item>,
}

fn prefix(depth: u8, ordinal: Option<u16>) -> String {
    let indent = "  ".repeat(usize::from(depth));
    match ordinal {
        None => format!("{indent}- "),
        Some(n) => format!("{indent}{n}. "),
    }
}

/// The item a typed line is, if it is one, and how many characters its prefix takes.
fn item_of(line: &[char]) -> Option<(Item, usize)> {
    let spaces = line.iter().take_while(|&&c| c == ' ').count();
    if spaces % 2 != 0 || spaces / 2 > usize::from(MAX_DEPTH) {
        return None;
    }
    let rest = &line[spaces..];
    let (ordinal, marker) = if rest.starts_with(&['-', ' ']) {
        (None, 2)
    } else {
        let digits = rest.iter().take_while(|c| c.is_ascii_digit()).count();
        if !(1..=4).contains(&digits) || rest[0] == '0' || !rest[digits..].starts_with(&['.', ' '])
        {
            return None;
        }
        let n: u16 = rest[..digits].iter().collect::<String>().parse().ok()?;
        (Some(n), digits + 2)
    };
    // A bare `- ` is someone still typing, not an item.
    rest[marker..]
        .iter()
        .any(|c| !c.is_whitespace())
        .then_some((
            Item {
                depth: (spaces / 2) as u8,
                ordinal,
            },
            spaces + marker,
        ))
}

/// The blocks of a typed text: quotes and code as they are, and a paragraph per list item among the rest. When a mention
/// (`spans`, in characters) would be cut apart, no list is read.
pub(crate) fn blocks(text: &str, spans: &[(usize, usize)]) -> Vec<Block> {
    let chars: Vec<char> = text.chars().collect();
    let segments = crate::markup::segments(&chars, spans);
    let whole = |s: &crate::markup::Block| Block {
        kind: s.kind.clone(),
        start: s.start,
        end: s.end,
        item: None,
    };
    let mut out: Vec<Block> = vec![];
    let mut items = 0;
    for segment in &segments {
        if segment.kind != Kind::Paragraph {
            out.push(whole(segment));
            continue;
        }
        let mut start = segment.start;
        // Whether the block before is a paragraph of this segment, which plain lines can join.
        let mut joins = false;
        for line in chars[segment.start..segment.end].split(|&c| c == '\n') {
            let end = start + line.len();
            // One level deeper than the item right above at most; the first item of a list is at the top.
            let deepest = out
                .last()
                .and_then(|b| b.item)
                .map_or(0, |above| above.depth.saturating_add(1));
            let found = item_of(line)
                .filter(|(item, _)| item.depth <= deepest && items < MAX_ITEMS)
                .filter(|(_, width)| !spans.iter().any(|&(a, _)| a >= start && a < start + width));
            let item = found.map(|(item, _)| item);
            items += usize::from(item.is_some());
            match out.last_mut() {
                // Plain lines stay together in one paragraph.
                Some(last) if joins && item.is_none() && last.item.is_none() => last.end = end,
                _ => out.push(Block {
                    kind: Kind::Paragraph,
                    start,
                    end,
                    item,
                }),
            }
            joins = true;
            start = end + 1;
        }
    }
    let cut = |&(a, b): &(usize, usize)| !out.iter().any(|x| a >= x.start && b <= x.end);
    if spans.iter().any(cut) {
        segments.iter().map(whole).collect()
    } else {
        out
    }
}

/// The extension value annotating the items of `blocks`.
fn value(blocks: &[Block]) -> V {
    let items = blocks
        .iter()
        .enumerate()
        .filter_map(|(at, b)| {
            let item = b.item?;
            let mut m = vec![
                (0, V::U(at as u64)),
                (1, V::U(u64::from(item.depth))),
                (2, V::U(if item.ordinal.is_some() { 2 } else { 1 })),
            ];
            if let Some(n) = item.ordinal {
                m.push((3, V::U(u64::from(n))));
            }
            Some(V::M(m))
        })
        .collect();
    V::M(vec![(0, V::A(items))])
}

/// `extensions` (the key-23 map of a create or an edit) with the list of `text` added, when it has one.
pub(crate) fn annotate(extensions: Option<V>, text: &str, spans: &[(usize, usize)]) -> Option<V> {
    let blocks = blocks(text, spans);
    if blocks.iter().all(|b| b.item.is_none()) {
        return extensions;
    }
    let entry = V::M(vec![(0, V::Bool(false)), (1, value(&blocks))]);
    let mut m = match extensions {
        Some(V::TM(m)) => m,
        _ => vec![],
    };
    m.retain(|(id, _)| id != EXT_LIST);
    m.push((EXT_LIST.to_string(), entry));
    Some(V::TM(m))
}

/// The list a received (or just written) `RichText` carries, as lines of its shown text. Empty when there is none, or
/// when anything about the annotation does not hold: the message then reads as its plain paragraphs.
pub fn read(rich_text: Option<&V>, extensions: Option<&V>) -> Vec<ListLine> {
    check(rich_text, extensions).unwrap_or_default()
}

fn check(rich_text: Option<&V>, extensions: Option<&V>) -> Option<Vec<ListLine>> {
    let entry = extensions?
        .tm()
        .ok()?
        .iter()
        .find(|(id, _)| id == EXT_LIST)
        .map(|(_, e)| e)?;
    let value = entry.get(1).ok()?;
    let fields = |v: &V, allowed: u64| match v {
        V::M(m) => m.iter().all(|(k, _)| *k < allowed),
        _ => false,
    };
    if !fields(value, 1) {
        return None;
    }
    let items = value.get(0).ok()?.a().ok()?;
    if !(1..=MAX_ITEMS).contains(&items.len()) {
        return None;
    }
    let blocks = rich_text?.get(1).ok()?.a().ok()?;
    // Where each block starts in the shown text: blocks are joined with line breaks.
    let mut starts = Vec::with_capacity(blocks.len());
    let mut line = 0u32;
    for block in blocks {
        let alone = V::M(vec![(0, V::U(1)), (1, V::A(vec![block.clone()]))]);
        let breaks = crate::events::message_text(&alone)?.matches('\n').count() as u32;
        starts.push((line, breaks + 1));
        line += breaks + 1;
    }
    let mut out = Vec::with_capacity(items.len());
    let mut above: Option<(u64, u8)> = None;
    for item in items {
        if !fields(item, 4) {
            return None;
        }
        let at = item.get(0).ok()?.u().ok()?;
        let depth = u8::try_from(item.get(1).ok()?.u().ok()?)
            .ok()
            .filter(|d| *d <= MAX_DEPTH)?;
        let ordinal = match (item.get(2).ok()?.u().ok()?, item.opt(3)) {
            (1, None) => None,
            (2, Some(n)) => Some(
                u16::try_from(n.u().ok()?)
                    .ok()
                    .filter(|n| (1..=9999).contains(n))?,
            ),
            _ => return None,
        };
        let deepest = match above {
            Some((last, _)) if at <= last => return None,
            Some((last, depth)) if at == last + 1 => depth + 1,
            _ => 0,
        };
        if depth > deepest {
            return None;
        }
        above = Some((at, depth));
        // A paragraph whose first words are unmarked and start with the marker an older app shows.
        let block = blocks.get(usize::try_from(at).ok().filter(|&i| i <= 4095)?)?;
        if block.get(0).ok()?.u().ok()? != 1 {
            return None;
        }
        let first = block.get(1).ok()?.a().ok()?.first()?;
        let unmarked = first
            .opt(2)
            .is_none_or(|m| m.a().is_ok_and(|a| a.is_empty()));
        if first.get(0).ok()?.u().ok()? != 1
            || !unmarked
            || !first
                .get(1)
                .ok()?
                .t()
                .ok()?
                .starts_with(&prefix(depth, ordinal))
        {
            return None;
        }
        let (line, lines) = *starts.get(at as usize)?;
        out.push(ListLine {
            line,
            lines,
            depth,
            ordinal,
        });
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::{formatted_text, message_text};

    fn sent(text: &str) -> (V, Option<V>) {
        (formatted_text(text), annotate(None, text, &[]))
    }

    fn item(line: u32, depth: u8, ordinal: Option<u16>) -> ListLine {
        ListLine {
            line,
            lines: 1,
            depth,
            ordinal,
        }
    }

    #[test]
    fn typed_lists_read_back_with_the_same_words() {
        let text = "Shopping\n- milk\n  - *oat*\n- eggs\n\n1. pay\n2. go";
        let (rich, ext) = sent(text);
        assert_eq!(message_text(&rich).unwrap(), text);
        assert_eq!(
            read(Some(&rich), ext.as_ref()),
            vec![
                item(1, 0, None),
                item(2, 1, None),
                item(3, 0, None),
                item(5, 0, Some(1)),
                item(6, 0, Some(2)),
            ]
        );
    }

    #[test]
    fn what_is_not_a_list_is_written_as_before() {
        for text in [
            "hello\nthere",
            "- ",
            "-no space",
            "01. zero",
            "10000. big",
            "  - starts deep",
            " - odd indent",
        ] {
            assert_eq!(annotate(None, text, &[]), None, "{text}");
            assert_eq!(
                formatted_text(text),
                crate::events::rich_text(text),
                "{text}"
            );
        }
        // A level may not be skipped: the deeper line is plain words.
        let (rich, ext) = sent("- a\n    - b");
        assert_eq!(read(Some(&rich), ext.as_ref()), vec![item(0, 0, None)]);
    }

    #[test]
    fn a_list_that_does_not_match_its_words_is_ignored_whole() {
        let (_, ext) = sent("- a\n- b");
        let other = formatted_text("- a\n2. b");
        assert!(read(Some(&other), ext.as_ref()).is_empty());
        let one_paragraph = crate::events::rich_text("- a\n- b");
        assert!(read(Some(&one_paragraph), ext.as_ref()).is_empty());
    }
}

// SPDX-License-Identifier: MPL-2.0
//! Bold, italic and strikethrough as people type them: `*bold*`, `_italic_`, `~struck~` (ADR-0413). The markers are a
//! local way of writing only. On the wire the message is a RichTextV1 tree whose text runs carry marks
//! (RICH_TEXT_AND_CONTENT_SECURITY "Paste/import"); a received tree is written back with the same markers.
//!
//! A marker opens a span when no letter or digit is before it and no space is after it, and closes one the other way round,
//! on the same line. Addresses and mentions are never read for markers, and pairs are only taken when properly nested.

/// Mark codes of RichTextV1 `text` inlines (om-numeric-fields `text_mark`).
const MARKS: [(char, u8); 3] = [('*', 1), ('_', 2), ('~', 4)];
/// More spans than this in one message and the rest stays as typed.
const MAX_STYLES: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Style {
    /// Character positions in the text without markers, `start < end`.
    pub start: usize,
    pub end: usize,
    pub mark: u8,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Parsed {
    /// The text without the markers that paired.
    pub plain: String,
    /// Sorted.
    pub styles: Vec<Style>,
    /// Positions of the removed markers in the input, sorted.
    removed: Vec<usize>,
}

impl Parsed {
    /// Where position `at` of the input lands in `plain`.
    pub(crate) fn shift(&self, at: usize) -> usize {
        at - self.removed.partition_point(|&r| r < at)
    }
}

/// Character ranges that hold an address (`://` or a leading `www.`), where markers are part of the address.
fn addresses(chars: &[char]) -> Vec<(usize, usize)> {
    let mut out = vec![];
    let mut start = 0;
    for i in 0..=chars.len() {
        if i < chars.len() && !chars[i].is_whitespace() {
            continue;
        }
        let word: String = chars[start..i].iter().collect::<String>().to_lowercase();
        let lead = word.trim_start_matches(|c: char| !c.is_alphanumeric());
        if word.contains("://") || lead.starts_with("www.") {
            // Markers right around the address still count.
            let is_marker = |c: &char| MARKS.iter().any(|(m, _)| m == c);
            let head = chars[start..i].iter().take_while(|c| is_marker(c)).count();
            let tail = chars[start + head..i]
                .iter()
                .rev()
                .take_while(|c| is_marker(c))
                .count();
            out.push((start + head, i - tail));
        }
        start = i + 1;
    }
    out
}

/// Read the markers of `text`; `keep` are character ranges (mentions) left exactly as written.
pub(crate) fn parse(text: &str, keep: &[(usize, usize)]) -> Parsed {
    let chars: Vec<char> = text.chars().collect();
    let mut shut = addresses(&chars);
    shut.extend_from_slice(keep);
    let inside = |i: usize| shut.iter().any(|&(a, b)| i >= a && i < b);
    // Unpaired openers, innermost last.
    let mut open: Vec<(char, usize)> = vec![];
    let mut pairs: Vec<(usize, usize, u8)> = vec![];
    for (i, &c) in chars.iter().enumerate() {
        if c == '\n' {
            open.clear();
            continue;
        }
        let Some(&(_, mark)) = MARKS.iter().find(|(m, _)| *m == c) else {
            continue;
        };
        if inside(i) {
            continue;
        }
        let before = i.checked_sub(1).map(|p| chars[p]);
        let after = chars.get(i + 1).copied();
        let edge = |x: Option<char>| x.is_none_or(|x| !x.is_alphanumeric() && x != c);
        let solid = |x: Option<char>| x.is_some_and(|x| !x.is_whitespace() && x != c);
        if solid(before)
            && edge(after)
            && let Some(at) = open.iter().rposition(|&(m, j)| m == c && i > j + 1)
        {
            if pairs.len() < MAX_STYLES {
                pairs.push((open[at].1, i, mark));
            }
            open.truncate(at);
        } else if edge(before) && solid(after) && !open.iter().any(|&(m, _)| m == c) {
            open.push((c, i));
        }
    }
    let mut removed: Vec<usize> = pairs.iter().flat_map(|&(a, b, _)| [a, b]).collect();
    removed.sort_unstable();
    let mut out = Parsed {
        plain: chars
            .iter()
            .enumerate()
            .filter(|(i, _)| removed.binary_search(i).is_err())
            .map(|(_, c)| *c)
            .collect(),
        styles: vec![],
        removed,
    };
    out.styles = pairs
        .iter()
        .map(|&(a, b, mark)| Style {
            start: out.shift(a + 1),
            end: out.shift(b),
            mark,
        })
        .filter(|s| s.start < s.end)
        .collect();
    out.styles.sort_unstable();
    out
}

/// Text written back with its markers.
pub(crate) struct Written {
    pub text: String,
    /// Positions (in characters of the plain text) at which a marker was written, sorted.
    opened: Vec<usize>,
    closed: Vec<usize>,
}

impl Written {
    /// Where the range `start..end` of the plain text starts and ends in `text`.
    pub(crate) fn place(&self, start: usize, end: usize) -> (usize, usize) {
        let upto = |v: &[usize], at: usize| v.partition_point(|&p| p <= at);
        let before = |v: &[usize], at: usize| v.partition_point(|&p| p < at);
        (
            start + upto(&self.opened, start) + upto(&self.closed, start),
            end + before(&self.opened, end) + before(&self.closed, end),
        )
    }
}

/// `plain` with `styles` written as markers. `keep` are ranges of `plain` (mentions). `None` when the markers would not
/// read back as the same styles: the words are then shown plain.
pub(crate) fn write(plain: &str, styles: &[Style], keep: &[(usize, usize)]) -> Option<Written> {
    let chars: Vec<char> = plain.chars().collect();
    let mut styles: Vec<Style> = styles
        .iter()
        .filter(|s| s.start < s.end && s.end <= chars.len())
        .filter(|s| MARKS.iter().any(|&(_, m)| m == s.mark))
        .copied()
        .collect();
    // Outermost first at one start.
    styles.sort_unstable_by_key(|s| (s.start, std::cmp::Reverse(s.end), s.mark));
    if styles.is_empty() || styles.len() > MAX_STYLES {
        return None;
    }
    let marker = |mark: u8| MARKS.iter().find(|&&(_, m)| m == mark).map(|&(c, _)| c);
    let mut out = Written {
        text: String::new(),
        opened: vec![],
        closed: vec![],
    };
    for i in 0..=chars.len() {
        let mut ending: Vec<&Style> = styles.iter().filter(|s| s.end == i).collect();
        ending.sort_unstable_by_key(|s| (std::cmp::Reverse(s.start), std::cmp::Reverse(s.mark)));
        for s in ending {
            out.text.extend(marker(s.mark));
            out.closed.push(i);
        }
        for s in styles.iter().filter(|s| s.start == i) {
            out.text.extend(marker(s.mark));
            out.opened.push(i);
        }
        if let Some(c) = chars.get(i) {
            out.text.push(*c);
        }
    }
    let moved: Vec<(usize, usize)> = keep.iter().map(|&(a, b)| out.place(a, b)).collect();
    let back = parse(&out.text, &moved);
    styles.sort_unstable();
    (back.plain == plain && back.styles == styles).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(start: usize, end: usize, mark: u8) -> Style {
        Style { start, end, mark }
    }

    #[test]
    fn markers_pair_only_around_words() {
        let p = parse("a *bold* and _it_ ~no~", &[]);
        assert_eq!(p.plain, "a bold and it no");
        assert_eq!(p.styles, [s(2, 6, 1), s(11, 13, 2), s(14, 16, 4)]);
        for plain in [
            "2*3*4",
            "snake_case_name",
            "** and __",
            "* not this *",
            "one *\ntwo*",
            "see https://example.org/_a_ now",
            "www.a.org/*x*",
            "a ~ b",
        ] {
            assert_eq!(parse(plain, &[]).plain, plain, "{plain}");
        }
        let p = parse("*_both_* (*x*) _https://a.org_", &[]);
        assert_eq!(p.plain, "both (x) https://a.org");
        assert_eq!(p.styles, [s(0, 4, 1), s(0, 4, 2), s(6, 7, 1), s(9, 22, 2)]);
        // Crossed markers: only the pair that closes first counts.
        assert_eq!(parse("*a _b* c_", &[]).plain, "a _b c_");
        // A mention is left as written.
        assert_eq!(parse("@_x_ hi", &[(0, 4)]).plain, "@_x_ hi");
    }

    #[test]
    fn what_is_written_reads_back_or_is_not_written() {
        for typed in ["a *bold* and _it_", "*_both_* and ~gone~", "*hi @Bob*"] {
            let p = parse(typed, &[]);
            assert_eq!(write(&p.plain, &p.styles, &[]).unwrap().text, typed);
        }
        let out = write("hi @Bob now", &[s(0, 7, 1)], &[(3, 7)]).unwrap();
        assert_eq!(out.text, "*hi @Bob* now");
        assert_eq!(out.place(3, 7), (4, 8));
        // Another app's spans that markers cannot say: inside a word, or crossing.
        assert!(write("abc", &[s(1, 2, 1)], &[]).is_none());
        assert!(write("a b c", &[s(0, 3, 1), s(2, 5, 2)], &[]).is_none());
        assert!(write("abc", &[s(0, 3, 3)], &[]).is_none());
    }
}

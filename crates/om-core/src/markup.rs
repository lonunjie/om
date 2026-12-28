// SPDX-License-Identifier: MPL-2.0
//! Formatting as people type it: `*bold*`, `_italic_`, `__underlined__`, `~struck~`, `||spoiler||`, `` `code` `` (ADR-0413,
//! ADR-0430), a line starting `> ` for a quote and lines between ```` ``` ```` fences for a code block. The markers are a
//! local way of writing only. On the wire the message is a RichTextV1 tree whose text runs carry marks and whose blocks
//! say what is a quote or code (RICH_TEXT_AND_CONTENT_SECURITY "Paste/import"); a received tree is written back with the
//! same markers.
//!
//! A marker opens a span when no letter or digit is before it and no space is after it, and closes one the other way round,
//! on the same line. Addresses, mentions and code are never read for markers, and pairs are only taken when properly
//! nested.

/// Mark codes of RichTextV1 `text` inlines (om-numeric-fields `text_mark`), with the characters that type each.
const MARKS: [(char, usize, u8); 6] = [
    ('*', 1, 1),
    ('_', 1, 2),
    ('_', 2, 3),
    ('~', 1, 4),
    ('|', 2, 5),
    ('`', 1, CODE),
];
const SPOILER: u8 = 5;
const CODE: u8 = 6;
/// More spans than this in one message and the rest stays as typed.
const MAX_STYLES: usize = 128;
const FENCE: [char; 3] = ['`', '`', '`'];
/// What a preview shows in place of hidden words.
const HIDDEN: &str = "\u{2022}\u{2022}\u{2022}";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Style {
    /// Character positions in the text without markers, `start < end`.
    pub start: usize,
    pub end: usize,
    pub mark: u8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Paragraph,
    Quote,
    /// With the language hint typed after the opening fence.
    Code(Option<String>),
}

/// One block: its kind and the characters it covers. Blocks are whole lines and follow one another with one line break.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Block {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Parsed {
    /// The text without the markers that paired, quote prefixes and code fences.
    pub plain: String,
    /// Sorted.
    pub styles: Vec<Style>,
    /// Positions of the removed characters in the input, sorted.
    removed: Vec<usize>,
}

impl Parsed {
    /// Where position `at` of the input lands in `plain`.
    pub(crate) fn shift(&self, at: usize) -> usize {
        at - self.removed.partition_point(|&r| r < at)
    }
}

fn is_marker(c: char) -> bool {
    MARKS.iter().any(|&(m, _, _)| m == c)
}

/// The language hint of an opening fence line, when it is one.
fn fence(line: &[char]) -> Option<Option<String>> {
    let rest = line.strip_prefix(&FENCE[..])?;
    (rest.len() <= 32
        && rest
            .iter()
            .all(|c| c.is_ascii_alphanumeric() || "+#.-_".contains(*c)))
    .then(|| (!rest.is_empty()).then(|| rest.iter().collect()))
}

/// The blocks of `chars`, in input positions: a quote's range keeps its `> ` prefixes and a code block's its fences.
/// `keep` are mentions: one inside what would be a code block leaves it as typed, since code holds no mentions.
pub(crate) fn segments(chars: &[char], keep: &[(usize, usize)]) -> Vec<Block> {
    let mut lines = vec![];
    let mut start = 0;
    for line in chars.split(|&c| c == '\n') {
        lines.push((start, start + line.len()));
        start += line.len() + 1;
    }
    let text = |i: usize| &chars[lines[i].0..lines[i].1];
    let quoted = |i: usize| text(i).starts_with(&['>', ' ']);
    let mut out: Vec<Block> = vec![];
    let mut i = 0;
    while i < lines.len() {
        if let Some(lang) = fence(text(i))
            && let Some(close) = (i + 1..lines.len()).find(|&j| text(j) == FENCE)
        {
            let (a, b) = (lines[i].0, lines[close].1);
            let words = (i + 1..close).any(|j| text(j).iter().any(|c| !c.is_whitespace()));
            if words && !keep.iter().any(|&(x, y)| x < b && y > a) {
                out.push(Block {
                    kind: Kind::Code(lang),
                    start: a,
                    end: b,
                });
                i = close + 1;
                continue;
            }
        }
        if quoted(i) {
            let mut j = i + 1;
            while j < lines.len() && quoted(j) {
                j += 1;
            }
            // A bare `> ` is someone still typing.
            if (i..j).any(|k| text(k)[2..].iter().any(|c| !c.is_whitespace())) {
                out.push(Block {
                    kind: Kind::Quote,
                    start: lines[i].0,
                    end: lines[j - 1].1,
                });
                i = j;
                continue;
            }
        }
        match out.last_mut() {
            Some(last) if last.kind == Kind::Paragraph => last.end = lines[i].1,
            _ => out.push(Block {
                kind: Kind::Paragraph,
                start: lines[i].0,
                end: lines[i].1,
            }),
        }
        i += 1;
    }
    out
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
            let head = chars[start..i]
                .iter()
                .take_while(|c| is_marker(**c))
                .count();
            let tail = chars[start + head..i]
                .iter()
                .rev()
                .take_while(|c| is_marker(**c))
                .count();
            out.push((start + head, i - tail));
        }
        start = i + 1;
    }
    out
}

/// A run of one marker character that types a mark, and whether it can open or close a span.
struct Token {
    at: usize,
    len: usize,
    mark: u8,
    opens: bool,
    closes: bool,
}

/// The markers of one line, `from..to`, outside `shut`.
fn tokens(chars: &[char], from: usize, to: usize, shut: &[(usize, usize)]) -> Vec<Token> {
    let mut out = vec![];
    let mut i = from;
    while i < to {
        let c = chars[i];
        let len = chars[i..to].iter().take_while(|&&x| x == c).count();
        let found = MARKS.iter().find(|&&(m, n, _)| m == c && n == len);
        if let Some(&(_, _, mark)) = found
            && !shut.iter().any(|&(a, b)| i < b && i + len > a)
        {
            let before = i.checked_sub(1).map(|p| chars[p]);
            let after = chars.get(i + len).copied();
            let edge = |x: Option<char>| x.is_none_or(|x| !x.is_alphanumeric() && x != c);
            let solid = |x: Option<char>| x.is_some_and(|x| !x.is_whitespace() && x != c);
            out.push(Token {
                at: i,
                len,
                mark,
                opens: edge(before) && solid(after),
                closes: solid(before) && edge(after),
            });
        }
        i += len;
    }
    out
}

/// The pairs of one line: `(opener position, closer position, marker length, mark)`. Code is found first; nothing inside
/// it is a marker.
fn pairs(tokens: &[Token], out: &mut Vec<(usize, usize, usize, u8)>) {
    let mut code: Vec<(usize, usize)> = vec![];
    let mut open_code = None;
    for t in tokens.iter().filter(|t| t.mark == CODE) {
        match open_code {
            Some(a) if t.closes => {
                code.push((a, t.at));
                open_code = None;
            }
            None if t.opens => open_code = Some(t.at),
            _ => {}
        }
    }
    // Unpaired openers, innermost last.
    let mut open: Vec<&Token> = vec![];
    for t in tokens {
        if out.len() >= MAX_STYLES {
            return;
        }
        if code.iter().any(|&(a, b)| t.at > a && t.at < b) {
            continue;
        }
        if t.mark == CODE {
            if let Some(&(_, b)) = code.iter().find(|&&(a, _)| a == t.at) {
                out.push((t.at, b, 1, CODE));
            }
            continue;
        }
        if t.closes
            && let Some(at) = open.iter().rposition(|o| o.mark == t.mark)
        {
            out.push((open[at].at, t.at, t.len, t.mark));
            open.truncate(at);
        } else if t.opens && !open.iter().any(|o| o.mark == t.mark) {
            open.push(t);
        }
    }
}

/// Read the markers of `text`; `keep` are character ranges (mentions) left exactly as written.
pub(crate) fn parse(text: &str, keep: &[(usize, usize)]) -> Parsed {
    let chars: Vec<char> = text.chars().collect();
    let mut shut = addresses(&chars);
    shut.extend_from_slice(keep);
    let blocks = segments(&chars, keep);
    let mut removed: Vec<usize> = vec![];
    let mut found = vec![];
    for block in &blocks {
        let lines: Vec<(usize, usize)> = {
            let mut start = block.start;
            chars[block.start..block.end]
                .split(|&c| c == '\n')
                .map(|l| {
                    let line = (start, start + l.len());
                    start += l.len() + 1;
                    line
                })
                .collect()
        };
        match block.kind {
            Kind::Code(_) => {
                // The fence lines, each with the line break that ties it to the code.
                removed.extend(block.start..lines[1].0);
                removed.extend(lines[lines.len() - 2].1..block.end);
            }
            _ => {
                for (mut from, to) in lines {
                    if block.kind == Kind::Quote {
                        removed.extend([from, from + 1]);
                        from += 2;
                    }
                    pairs(&tokens(&chars, from, to, &shut), &mut found);
                }
            }
        }
    }
    for &(a, b, len, _) in &found {
        removed.extend(a..a + len);
        removed.extend(b..b + len);
    }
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
    out.styles = found
        .iter()
        .map(|&(a, b, len, mark)| Style {
            start: out.shift(a + len),
            end: out.shift(b),
            mark,
        })
        .filter(|s| s.start < s.end)
        .collect();
    out.styles.sort_unstable();
    out
}

/// The blocks of `text` as ranges of its [`parse`]d plain text.
fn plain_blocks(text: &str, keep: &[(usize, usize)], parsed: &Parsed) -> Vec<Block> {
    let chars: Vec<char> = text.chars().collect();
    segments(&chars, keep)
        .into_iter()
        .map(|b| Block {
            start: parsed.shift(b.start),
            end: parsed.shift(b.end),
            kind: b.kind,
        })
        .collect()
}

/// The words of a message as typed, for a preview: without markers, and with hidden words left out.
pub(crate) fn preview(text: &str) -> String {
    let parsed = parse(text, &[]);
    let chars: Vec<char> = parsed.plain.chars().collect();
    let mut out = String::new();
    let mut at = 0;
    for s in parsed.styles.iter().filter(|s| s.mark == SPOILER) {
        if s.start >= at {
            out.extend(&chars[at..s.start]);
            out.push_str(HIDDEN);
            at = s.end;
        }
    }
    out.extend(&chars[at..]);
    out
}

/// Text written back with its markers.
pub(crate) struct Written {
    pub text: String,
    /// For each thing written in: the position in the plain text it was put before, and how many characters it has. Those
    /// that open something (sorted) go before the character at that position, those that close it after the one before.
    opened: Vec<(usize, usize)>,
    closed: Vec<(usize, usize)>,
}

impl Written {
    /// Where the range `start..end` of the plain text starts and ends in `text`.
    pub(crate) fn place(&self, start: usize, end: usize) -> (usize, usize) {
        let sum = |v: &[(usize, usize)], keep: &dyn Fn(usize) -> bool| -> usize {
            v.iter().filter(|x| keep(x.0)).map(|x| x.1).sum()
        };
        (
            start + sum(&self.opened, &|p| p <= start) + sum(&self.closed, &|p| p <= start),
            end + sum(&self.opened, &|p| p < end) + sum(&self.closed, &|p| p < end),
        )
    }
}

/// `plain` with `blocks` and `styles` written as markers. `keep` are ranges of `plain` (mentions). `None` when there is
/// nothing to write, or the markers would not read back as the same blocks and styles: the words are then shown plain.
pub(crate) fn write(
    plain: &str,
    blocks: &[Block],
    styles: &[Style],
    keep: &[(usize, usize)],
) -> Option<Written> {
    let chars: Vec<char> = plain.chars().collect();
    let mut styles: Vec<Style> = styles
        .iter()
        .filter(|s| s.start < s.end && s.end <= chars.len())
        .filter(|s| MARKS.iter().any(|&(_, _, m)| m == s.mark))
        .copied()
        .collect();
    // Outermost first at one start; code innermost.
    styles.sort_unstable_by_key(|s| (s.start, std::cmp::Reverse(s.end), s.mark));
    let plain_only = blocks.iter().all(|b| b.kind == Kind::Paragraph);
    if (styles.is_empty() && plain_only) || styles.len() > MAX_STYLES {
        return None;
    }
    let marker = |mark: u8| {
        MARKS
            .iter()
            .find(|&&(_, _, m)| m == mark)
            .map(|&(c, n, _)| std::iter::repeat_n(c, n).collect::<String>())
            .unwrap_or_default()
    };
    let mut out = Written {
        text: String::new(),
        opened: vec![],
        closed: vec![],
    };
    fn put(text: &mut String, list: &mut Vec<(usize, usize)>, at: usize, s: &str) {
        text.push_str(s);
        list.push((at, s.chars().count()));
    }
    let mut quoting = false;
    for i in 0..=chars.len() {
        let mut ending: Vec<&Style> = styles.iter().filter(|s| s.end == i).collect();
        ending.sort_unstable_by_key(|s| (std::cmp::Reverse(s.start), std::cmp::Reverse(s.mark)));
        for s in ending {
            put(&mut out.text, &mut out.closed, i, &marker(s.mark));
        }
        for b in blocks.iter().filter(|b| b.end == i) {
            match b.kind {
                Kind::Code(_) => put(&mut out.text, &mut out.closed, i, "\n```"),
                Kind::Quote => quoting = false,
                Kind::Paragraph => {}
            }
        }
        for b in blocks.iter().filter(|b| b.start == i) {
            match &b.kind {
                Kind::Code(lang) => {
                    let line = format!("```{}\n", lang.as_deref().unwrap_or(""));
                    put(&mut out.text, &mut out.opened, i, &line);
                }
                Kind::Quote => {
                    quoting = true;
                    put(&mut out.text, &mut out.opened, i, "> ");
                }
                Kind::Paragraph => {}
            }
        }
        // A further line of a quote.
        if quoting
            && i > 0
            && chars.get(i - 1) == Some(&'\n')
            && !blocks.iter().any(|b| b.start == i)
        {
            put(&mut out.text, &mut out.opened, i, "> ");
        }
        for s in styles.iter().filter(|s| s.start == i) {
            put(&mut out.text, &mut out.opened, i, &marker(s.mark));
        }
        if let Some(c) = chars.get(i) {
            out.text.push(*c);
        }
    }
    let moved: Vec<(usize, usize)> = keep.iter().map(|&(a, b)| out.place(a, b)).collect();
    let back = parse(&out.text, &moved);
    styles.sort_unstable();
    let shape = |b: &[Block]| {
        if b.iter().all(|b| b.kind == Kind::Paragraph) {
            vec![]
        } else {
            b.to_vec()
        }
    };
    (back.plain == plain
        && back.styles == styles
        && shape(&plain_blocks(&out.text, &moved, &back)) == shape(blocks))
    .then_some(out)
}

/// [`write`], and when the markers cannot say all of another app's marks, what is hidden still stays hidden.
pub(crate) fn write_back(
    plain: &str,
    blocks: &[Block],
    styles: &[Style],
    keep: &[(usize, usize)],
) -> Option<Written> {
    write(plain, blocks, styles, keep).or_else(|| {
        let hidden: Vec<Style> = styles
            .iter()
            .filter(|s| s.mark == SPOILER)
            .copied()
            .collect();
        (!hidden.is_empty() && hidden.len() < styles.len())
            .then(|| write(plain, blocks, &hidden, keep))
            .flatten()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(start: usize, end: usize, mark: u8) -> Style {
        Style { start, end, mark }
    }

    fn back(typed: &str) -> Option<String> {
        let p = parse(typed, &[]);
        let blocks = plain_blocks(typed, &[], &p);
        write(&p.plain, &blocks, &p.styles, &[]).map(|w| w.text)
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
            "a || b",
            "x||y||",
            "___three___",
            "a ` b",
            "> ",
            "```",
            "```\nnot closed",
            "```\n\n```",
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
    fn underline_spoiler_and_code_marks() {
        let p = parse("__u__ ||s *b*|| `a*b* _c_`", &[]);
        assert_eq!(p.plain, "u s b a*b* _c_");
        assert_eq!(p.styles, [s(0, 1, 3), s(2, 5, 5), s(4, 5, 1), s(6, 14, 6)]);
        // Code wins over a marker that would reach into it.
        assert_eq!(parse("*a `b* c`", &[]).plain, "*a b* c");
        assert_eq!(parse("||https://a.org/x||", &[]).plain, "https://a.org/x");
    }

    #[test]
    fn quotes_and_code_blocks() {
        let typed = "hi\n> one *two*\n> three\n```rust\nlet a = *b*;\n\n```\nbye";
        let p = parse(typed, &[]);
        assert_eq!(p.plain, "hi\none two\nthree\nlet a = *b*;\n\nbye");
        let kinds: Vec<Kind> = plain_blocks(typed, &[], &p)
            .into_iter()
            .map(|b| b.kind)
            .collect();
        assert_eq!(
            kinds,
            [
                Kind::Paragraph,
                Kind::Quote,
                Kind::Code(Some("rust".into())),
                Kind::Paragraph
            ]
        );
        assert_eq!(back(typed).unwrap(), typed);
        for typed in ["> a\n> \n> b", "> a\n\n> b", "```\nx\n```\n> y"] {
            assert_eq!(back(typed).unwrap(), typed, "{typed}");
        }
        // A mention inside what would be code keeps it as typed.
        assert_eq!(parse("```\n@Bob\n```", &[(4, 8)]).plain, "```\n@Bob\n```");
    }

    #[test]
    fn a_preview_leaves_hidden_words_out() {
        assert_eq!(
            preview("it ||was *him*|| all along"),
            "it \u{2022}\u{2022}\u{2022} all along"
        );
        assert_eq!(preview("> *q*"), "q");
    }

    #[test]
    fn what_is_written_reads_back_or_is_not_written() {
        for typed in [
            "a *bold* and _it_",
            "*_both_* and ~gone~",
            "*hi @Bob*",
            "__u__ and ||s|| and `c`",
            "*`x`* _||y||_",
        ] {
            assert_eq!(back(typed).unwrap(), typed);
        }
        let whole = |end| {
            [Block {
                kind: Kind::Paragraph,
                start: 0,
                end,
            }]
        };
        let out = write("hi @Bob now", &whole(11), &[s(0, 7, 1)], &[(3, 7)]).unwrap();
        assert_eq!(out.text, "*hi @Bob* now");
        assert_eq!(out.place(3, 7), (4, 8));
        // Another app's spans that markers cannot say: inside a word, or crossing.
        assert!(write("abc", &whole(3), &[s(1, 2, 1)], &[]).is_none());
        assert!(write("a b c", &whole(5), &[s(0, 3, 1), s(2, 5, 2)], &[]).is_none());
        // Underline with italic on the same words cannot be typed; the hidden words stay hidden.
        let mixed = [s(0, 1, 2), s(0, 1, 3), s(2, 3, 5)];
        assert!(write("a b", &whole(3), &mixed, &[]).is_none());
        assert_eq!(
            write_back("a b", &whole(3), &mixed, &[]).unwrap().text,
            "a ||b||"
        );
    }
}

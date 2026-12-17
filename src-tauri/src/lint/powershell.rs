//! Quotes, parentheses and braces left open or closed twice in PowerShell code.
//!
//! Not a parser: the one there is in Rust (tree-sitter's) refuses one working
//! script in seven. What is here says little, and nothing at all about code
//! whose reading depends on more than it knows (`Err(None)`).

use super::Found;

const SINGLE: [char; 5] = ['\'', '\u{2018}', '\u{2019}', '\u{201a}', '\u{201b}'];
const DOUBLE: [char; 4] = ['"', '\u{201c}', '\u{201d}', '\u{201e}'];

/// `$(` in a `"` in a `$(`…: further in than this, it gives up.
const MAX_DEPTH: usize = 50;

struct Scan<'a> {
    source: &'a str,
    at: usize,
    depth: usize,
}

/// Where something opened, and what it is.
struct Open(usize, char);

pub fn mistakes(source: &str) -> Vec<Found> {
    let at = if source.starts_with('\u{feff}') { 3 } else { 0 };
    let mut scan = Scan {
        source,
        at,
        depth: 0,
    };
    match scan.code(None) {
        // The first one only: what comes after it is read wrong.
        Err(Some((start, end, message))) => vec![Found {
            start,
            end,
            code: "syntax",
            error: true,
            message,
        }],
        Ok(()) | Err(None) => Vec::new(),
    }
}

/// Start, end, what is wrong.
type Mistake = (usize, usize, String);
/// What stops the reading: a mistake, or not being sure of one.
type Stop = Option<Mistake>;

impl Scan<'_> {
    fn rest(&self) -> &str {
        &self.source[self.at..]
    }

    fn next(&mut self) -> Option<char> {
        let c = self.rest().chars().next()?;
        self.at += c.len_utf8();
        Some(c)
    }

    /// Past the next `end`, or to the end of the text when there is none.
    fn skip_past(&mut self, end: &str) -> bool {
        let found = self.rest().find(end);
        self.at = found.map_or(self.source.len(), |i| self.at + i + end.len());
        found.is_some()
    }

    /// Code up to the end of the text, or to the `)` of the `$(` that is `inside`.
    fn code(&mut self, inside: Option<usize>) -> Result<(), Stop> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(None);
        }
        let mut open: Vec<Open> = inside.map(|at| Open(at, '(')).into_iter().collect();
        // Whether a `#` here starts a comment.
        let mut at_word_start = true;
        loop {
            let start = self.at;
            let Some(c) = self.next() else { break };
            let was_at_word_start = std::mem::replace(&mut at_word_start, false);
            match c {
                '`' => at_word_start = self.next() == Some('\n'),
                '#' if was_at_word_start => {
                    self.skip_past("\n");
                    at_word_start = true;
                }
                // A comment after `$a`, a plain character in `a#b`: sure only
                // when the rest of the line reads the same both ways.
                '#' => self.sure_unless(&['(', ')', '{', '}', '`', '<', '@'])?,
                '<' if self.rest().starts_with('#') => {
                    if !self.skip_past("#>") {
                        return Err(never_closed(start, "<#"));
                    }
                    at_word_start = true;
                }
                '@' if self.here_string(start)? => {}
                '$' if self.rest().starts_with('{') => self.braced_name()?,
                '$' if self.rest().starts_with('$') => {
                    self.next();
                }
                // The rest goes to the program as it is, up to a `|` or `&&` outside
                // quotes. In the middle of a word it can be `$i-- % 2`.
                '-' if self.rest().starts_with("-%") => {
                    if !was_at_word_start {
                        return Err(None);
                    }
                    self.sure_unless(&['|', '&'])?;
                    self.skip_past("\n");
                    at_word_start = true;
                }
                '(' | '{' => {
                    open.push(Open(start, c));
                    at_word_start = true;
                }
                ')' | '}' => {
                    let wanted = if c == ')' { '(' } else { '{' };
                    match open.pop() {
                        Some(Open(_, is)) if is == wanted => {}
                        Some(Open(at, is)) => return Err(never_closed(at, &is.to_string())),
                        None => {
                            let message = format!("This {c} closes nothing");
                            return Err(Some((start, self.at, message)));
                        }
                    }
                    if inside.is_some() && open.is_empty() {
                        self.depth -= 1;
                        return Ok(());
                    }
                }
                _ if SINGLE.contains(&c) => self.single_quoted(start)?,
                _ if DOUBLE.contains(&c) => self.double_quoted(start)?,
                _ => at_word_start = c.is_whitespace() || ";|&".contains(c),
            }
        }
        match open.pop() {
            Some(Open(at, is)) => Err(never_closed(at, &is.to_string())),
            None => Ok(()),
        }
    }

    /// Gives up when the rest of the line holds a quote or one of `others`.
    fn sure_unless(&self, others: &[char]) -> Result<(), Stop> {
        let line = self.rest().split('\n').next().unwrap_or_default();
        let unsure = |c| SINGLE.contains(&c) || DOUBLE.contains(&c) || others.contains(&c);
        if line.contains(unsure) {
            return Err(None);
        }
        Ok(())
    }

    /// The `{name}` of a `${name}`, where a backtick can hide the `}`.
    fn braced_name(&mut self) -> Result<(), Stop> {
        let start = self.at;
        if !self.skip_past("}") || self.source[start..self.at].contains('`') {
            return Err(None);
        }
        Ok(())
    }

    /// `@'` or `@"` at the end of a line: text up to the same quote and `@` that start one.
    fn here_string(&mut self, start: usize) -> Result<bool, Stop> {
        let mut rest = self.rest().chars();
        let Some(quote) = rest.next() else {
            return Ok(false);
        };
        let same: &[char] = if SINGLE.contains(&quote) {
            &SINGLE
        } else if DOUBLE.contains(&quote) {
            &DOUBLE
        } else {
            return Ok(false);
        };
        let line = rest.as_str().split('\n').next().unwrap_or_default();
        if !line.trim().is_empty() {
            return Ok(false);
        }
        let ends = same.iter().filter_map(|q| {
            let end = format!("\n{q}@");
            self.rest().find(&end).map(|i| i + end.len())
        });
        match ends.min() {
            Some(end) => {
                let text = &self.rest()[..end];
                // Its `$( )` can hold a here-string, whose end is not this one's.
                if same == DOUBLE && text.contains("$(") && text.contains("@") && {
                    let body = &text[..text.len() - 1];
                    SINGLE
                        .iter()
                        .chain(&DOUBLE)
                        .any(|q| body.contains(&format!("@{q}")))
                } {
                    return Err(None);
                }
                self.at += end;
                Ok(true)
            }
            None => Err(Some((
                start,
                start + 1 + quote.len_utf8(),
                format!("This @{quote} is never closed: {quote}@ goes at the start of a line"),
            ))),
        }
    }

    fn single_quoted(&mut self, start: usize) -> Result<(), Stop> {
        while let Some(c) = self.next() {
            if SINGLE.contains(&c) && !self.doubled(&SINGLE) {
                return Ok(());
            }
        }
        Err(self.open_quote(start))
    }

    fn double_quoted(&mut self, start: usize) -> Result<(), Stop> {
        while let Some(c) = self.next() {
            match c {
                '`' => {
                    self.next();
                }
                '$' if self.rest().starts_with('{') => self.braced_name()?,
                '$' if self.rest().starts_with('$') => {
                    self.next();
                }
                '$' if self.rest().starts_with('(') => {
                    let at = self.at;
                    self.next();
                    self.code(Some(at))?;
                }
                _ if DOUBLE.contains(&c) && !self.doubled(&DOUBLE) => return Ok(()),
                _ => {}
            }
        }
        Err(self.open_quote(start))
    }

    fn open_quote(&self, start: usize) -> Stop {
        never_closed(
            start,
            &self.source[start..].chars().take(1).collect::<String>(),
        )
    }

    /// A quote written twice is the quote itself.
    fn doubled(&mut self, quotes: &[char]) -> bool {
        let doubled = self.rest().starts_with(quotes);
        if doubled {
            self.next();
        }
        doubled
    }
}

fn never_closed(start: usize, what: &str) -> Stop {
    Some((
        start,
        start + what.len(),
        format!("This {what} is never closed"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn working_code_has_nothing_to_say() {
        for source in [
            "",
            "Get-Process | Where-Object { $_.CPU -gt 10 }",
            "Write-Host \"a $(Get-Date -Format \"yyyy\") b\" # it's (fine",
            "'it''s' ; \"say \"\"hi\"\" `\" $(\")\")\"",
            "@'\nit's \"( {\n'@ | Out-File x",
            "$x = @\"  \r\nit's $(\n\"@\r\n$y",
            "<# it's ( #> ls",
            "${a(b} + 1",
            "Write-Host a#b' '",
            "Write-Host `' `( `{",
            "cmd --% /c echo \"(\nls",
            "Write-Host foo] [bar",
            "\u{201c}curly\" + \u{2018}quotes'",
            "@{ a = @(1, 2) }",
            "Get-Item `\n# it's a comment",
            "$a = $b# it's",
            "$i++# it's",
            "$x = (curl http://h/?a=#b)",
            "(git log --format=#%h)",
            "if ($a) { icacls.exe C:\\x --% /grant Users:(OI)F | Out-Null }",
            "@\"\n$(@\"\n}\n\"@)\n\"@",
            "\u{feff}# it's fine",
            "${a`u{2195}} = 42",
            "\"${a\"b}\"",
            "if ($i--%2) {\n  ls\n}",
            "if ($a) { cmd.exe --% /c dir && ls }",
            "\"cost $$(\"",
            "if ($a) {# it's\n}",
        ] {
            assert!(
                mistakes(source).is_empty(),
                "{source}: {}",
                mistakes(source)[0].message
            );
        }
    }

    #[test]
    fn what_is_left_open_is_shown_where_it_opened() {
        for (source, line, at, what) in [
            ("ls\nWrite-Host \"a", 2, "\"", "This \" is"),
            ("if ($a) {\n  'x'", 1, "{", "This { is"),
            ("foo(1, 2", 1, "(", "This ( is"),
            ("if ($a { 1 }", 1, "($a", "This ( is"),
            ("ls }", 1, "}", "closes nothing"),
            ("\"$(ls\"", 1, "\"", "never closed"),
            ("x = @'\nabc\n  '@", 1, "@'", "start of a line"),
            ("<# ls", 1, "<#", "never closed"),
            ("'it's'", 1, "'", "never closed"),
        ] {
            let found = mistakes(source);
            assert_eq!(found.len(), 1, "{source}");
            let Found {
                start,
                end,
                message,
                ..
            } = &found[0];
            assert_eq!(source[..*start].matches('\n').count() + 1, line, "{source}");
            assert!(
                source[*start..].starts_with(at) || source[..*end].ends_with(at),
                "{source}: {start}"
            );
            assert!(message.contains(what), "{source}: {message}");
        }
    }

    #[test]
    fn a_curly_quote_is_shown_whole_and_deep_nesting_ends_quietly() {
        let found = mistakes("é \u{2018}abc\nls");
        assert_eq!((found[0].start, found[0].end), (3, 6));
        assert!(mistakes(&"\"$(".repeat(80_000)).is_empty());
    }

    /// `SSIX_PS_CORPUS=<file listing scripts that work> cargo test ps_corpus -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn ps_corpus_has_nothing_to_say() {
        let list = std::fs::read_to_string(std::env::var("SSIX_PS_CORPUS").unwrap()).unwrap();
        let mut flagged = 0;
        for path in list.lines() {
            let Ok(text) = std::fs::read_to_string(path) else {
                continue;
            };
            for found in mistakes(&text) {
                flagged += 1;
                println!("{path}:{}: {}", found.start, found.message);
            }
        }
        assert_eq!(flagged, 0);
    }
}

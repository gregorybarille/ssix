//! Quotes, parentheses and braces left open or closed twice in PowerShell code.
//!
//! Not a parser: the one there is in Rust (tree-sitter's) refuses one working
//! script in seven. What is here is sure of what it says, and says little.

use super::Found;

const SINGLE: [char; 5] = ['\'', '\u{2018}', '\u{2019}', '\u{201a}', '\u{201b}'];
const DOUBLE: [char; 4] = ['"', '\u{201c}', '\u{201d}', '\u{201e}'];

struct Scan<'a> {
    source: &'a str,
    at: usize,
}

/// Where something opened, and what it is.
struct Open(usize, char);

pub fn mistakes(source: &str) -> Vec<Found> {
    let mut scan = Scan { source, at: 0 };
    match scan.code(None) {
        Ok(()) => Vec::new(),
        // The first one only: what comes after it is read wrong.
        Err((start, end, message)) => vec![Found {
            start,
            end,
            line: source[..start].matches('\n').count() + 1,
            code: "syntax",
            error: true,
            message,
        }],
    }
}

type Mistake = (usize, usize, String);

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
    fn code(&mut self, inside: Option<usize>) -> Result<(), Mistake> {
        let mut open: Vec<Open> = inside.map(|at| Open(at, '(')).into_iter().collect();
        // Whether a word is being read, where a `#` is a plain character.
        let mut in_word = false;
        loop {
            let start = self.at;
            let Some(c) = self.next() else { break };
            let was_in_word = std::mem::replace(&mut in_word, false);
            match c {
                '`' => {
                    self.next();
                    in_word = true;
                }
                '#' if !was_in_word => {
                    self.skip_past("\n");
                }
                '<' if self.rest().starts_with('#') => {
                    if !self.skip_past("#>") {
                        return Err(never_closed(start, "<#"));
                    }
                }
                '@' if self.here_string(start)? => {}
                '$' if self.rest().starts_with('{') => {
                    self.skip_past("}");
                }
                // The rest of the line goes to the program as it is.
                '-' if !was_in_word && self.rest().starts_with("-%") => {
                    self.skip_past("\n");
                }
                '(' | '{' => open.push(Open(start, c)),
                ')' | '}' => {
                    let wanted = if c == ')' { '(' } else { '{' };
                    match open.pop() {
                        Some(Open(_, is)) if is == wanted => {}
                        Some(Open(at, is)) => return Err(never_closed(at, &is.to_string())),
                        None => {
                            let message = format!("This {c} closes nothing");
                            return Err((start, self.at, message));
                        }
                    }
                    if inside.is_some() && open.is_empty() {
                        return Ok(());
                    }
                }
                _ if SINGLE.contains(&c) => self.single_quoted(start)?,
                _ if DOUBLE.contains(&c) => self.double_quoted(start)?,
                _ => in_word = !(c.is_whitespace() || ";|&,=[]".contains(c)),
            }
        }
        match open.pop() {
            Some(Open(at, is)) => Err(never_closed(at, &is.to_string())),
            None => Ok(()),
        }
    }

    /// `@'` or `@"` at the end of a line: text up to the same quote and `@` that start one.
    fn here_string(&mut self, start: usize) -> Result<bool, Mistake> {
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
                self.at += end;
                Ok(true)
            }
            None => Err((
                start,
                start + 1 + quote.len_utf8(),
                format!("This @{quote} is never closed: {quote}@ goes at the start of a line"),
            )),
        }
    }

    fn single_quoted(&mut self, start: usize) -> Result<(), Mistake> {
        while let Some(c) = self.next() {
            if SINGLE.contains(&c) && !self.doubled(&SINGLE) {
                return Ok(());
            }
        }
        Err(never_closed(start, "'"))
    }

    fn double_quoted(&mut self, start: usize) -> Result<(), Mistake> {
        while let Some(c) = self.next() {
            match c {
                '`' => {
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
        Err(never_closed(start, "\""))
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

fn never_closed(start: usize, what: &str) -> Mistake {
    // A typographic quote is longer than the one it is named as: the place is its start.
    (
        start,
        start + what.len(),
        format!("This {what} is never closed"),
    )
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
            assert_eq!(found[0].line, line, "{source}");
            assert!(
                source[*start..].starts_with(at) || source[..*end].ends_with(at),
                "{source}: {start}"
            );
            assert!(message.contains(what), "{source}: {message}");
        }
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
                println!("{path}:{}: {}", found.line, found.message);
            }
        }
        assert_eq!(flagged, 0);
    }
}

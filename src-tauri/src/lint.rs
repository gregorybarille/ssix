//! Checks shell code for mistakes, with Shuck's parser and rules.
//!
//! The check runs in a process of its own: this same program, started with
//! [`CHILD_ARG`]. Shuck is young, a release build ends on any panic, and a
//! script with thousands of findings takes it minutes. There it can fail or be
//! stopped without taking the open terminals with it.

use serde::{Deserialize, Serialize};
use shuck_linter::{code_to_rule, lint, AnalysisRequest, LinterSettings, Severity, ShellDialect};
use shuck_parser::parser::Parser;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
#[cfg(test)]
use ts_rs::TS;

/// The first argument of the checking process; the shell comes second.
const CHILD_ARG: &str = "--ssix-lint-shell";
const DEADLINE: Duration = Duration::from_secs(3);
/// The size limit of a saved script, the longest thing checked.
const MAX_BYTES: usize = 256 * 1024;
/// More would not be read, and a broken quote can give thousands.
const MAX_FINDINGS: usize = 50;
const SHELLS: [&str; 6] = ["sh", "dash", "bash", "ksh", "mksh", "zsh"];

/// Style rules worth a warning for a command: quoting, and looping over output.
const ADDED_RULES: [&str; 4] = ["S001", "S003", "S004", "S008"];
/// A variable never used, or never set: here it is often the host's, or the
/// next command's.
const LEFT_OUT_RULES: [&str; 2] = ["C001", "C006"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = "../../src/types/generated/"))]
pub struct LintFinding {
    /// From 1.
    pub line: u32,
    /// Where it starts and ends, in UTF-16 units as a text field counts.
    pub start: u32,
    pub end: u32,
    /// The rule, or "syntax".
    pub code: String,
    /// It would not run as written, as opposed to a risk.
    pub error: bool,
    pub message: String,
}

fn findings(source: &str, shell: &str) -> Vec<LintFinding> {
    let dialect = ShellDialect::from_name(shell);
    let parsed = Parser::with_dialect(source, dialect.parser_dialect()).parse();
    let mut settings = LinterSettings::default().with_shell(dialect);
    for rule in ADDED_RULES.iter().filter_map(|code| code_to_rule(code)) {
        settings.rules.insert(rule);
    }
    for rule in LEFT_OUT_RULES.iter().filter_map(|code| code_to_rule(code)) {
        settings.rules.remove(rule);
    }

    // (start in bytes, end, line, code, error, message). Code that does not parse
    // gets its syntax errors alone: rules on a tree put back together say the
    // same thing again, or something untrue.
    let mut all: Vec<(usize, usize, usize, &str, bool, String)> = if parsed.diagnostics.is_empty() {
        lint(AnalysisRequest::from_parse_result(
            &parsed, source, &settings,
        ))
        .into_iter()
        .map(|d| {
            let (start, end) = (d.span.start, d.span.end);
            let error = matches!(d.severity, Severity::Error);
            let code = d.code();
            (
                start.offset(),
                end.offset(),
                start.line(),
                code,
                error,
                d.message,
            )
        })
        .collect()
    } else {
        parsed
            .diagnostics
            .iter()
            .map(|d| {
                let (start, end) = (d.span.start, d.span.end);
                let message = d.message.clone();
                (
                    start.offset(),
                    end.offset(),
                    start.line(),
                    "syntax",
                    true,
                    message,
                )
            })
            .collect()
    };
    all.sort_by_key(|f| f.0);
    all.truncate(MAX_FINDINGS);

    let utf16 = |offset: usize| {
        let text = source.get(..offset).unwrap_or(source);
        text.encode_utf16().count() as u32
    };
    all.into_iter()
        .map(|(start, end, line, code, error, message)| LintFinding {
            line: line as u32,
            start: utf16(start),
            end: utf16(end),
            code: code.to_string(),
            error,
            message,
        })
        .collect()
}

/// The checking process: code on its input, findings on its output. True when
/// this run was one, and the app must not start.
pub fn ran_as_child() -> bool {
    // `args_os`: `args` panics on a path that is not Unicode, at every launch.
    let mut args = std::env::args_os().skip(1);
    if args.next().is_none_or(|arg| arg != CHILD_ARG) {
        return false;
    }
    let shell = args.next().unwrap_or_default();
    // SSIX stops a check that takes too long, unless it quit meanwhile.
    std::thread::spawn(|| {
        std::thread::sleep(DEADLINE + Duration::from_secs(1));
        std::process::exit(1);
    });
    let mut source = String::new();
    if std::io::stdin().read_to_string(&mut source).is_ok() {
        if let Ok(json) = serde_json::to_vec(&findings(&source, &shell.to_string_lossy())) {
            let _ = std::io::stdout().write_all(&json);
        }
    }
    true
}

/// Check `source` as `shell` code in a process of `program`, which is SSIX itself.
pub fn check(program: &Path, source: &str, shell: &str) -> Result<Vec<LintFinding>, String> {
    if !SHELLS.contains(&shell) {
        return Err(format!("{} code cannot be checked", shell));
    }
    if source.len() > MAX_BYTES {
        return Err("The code is too long to check".to_string());
    }
    let mut command = Command::new(program);
    command
        .args([CHILD_ARG, shell])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(crate::ssh::proxy::CREATE_NO_WINDOW);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("The check did not start: {}", e))?;

    // Each pipe has a thread: a long text or answer fills one, and blocks.
    let (stdin, stdout) = (child.stdin.take(), child.stdout.take());
    let text = source.to_string();
    std::thread::spawn(move || stdin.map(|mut pipe| pipe.write_all(text.as_bytes())));
    let answer = std::thread::spawn(move || {
        let mut json = Vec::new();
        stdout.map(|mut pipe| pipe.read_to_end(&mut json));
        json
    });

    let until = Instant::now() + DEADLINE;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(5)),
            stopped => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(match stopped {
                    Err(e) => format!("The check failed: {}", e),
                    _ => "The check took too long".to_string(),
                });
            }
        }
    };
    if !status.success() {
        return Err("The check failed".to_string());
    }
    serde_json::from_slice(&answer.join().unwrap_or_default())
        .map_err(|e| format!("The check failed: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn codes(source: &str, shell: &str) -> Vec<String> {
        findings(source, shell)
            .into_iter()
            .map(|f| f.code)
            .collect()
    }

    #[test]
    fn plain_commands_have_nothing_to_say() {
        for source in [
            "",
            "df -h",
            "docker ps | awk '{print $1}'",
            "export PATH=$PATH:/opt/bin",
            "echo \"$SOME_VARIABLE_OF_THE_HOST\"",
            "sudo systemctl restart vvvvvvvvvvv",
            "read -r name",
        ] {
            assert_eq!(findings(source, "bash"), vec![], "{source}");
        }
    }

    #[test]
    fn a_syntax_error_is_said_once_where_it_is() {
        let found = findings("df -h\necho \"never closed", "bash");
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].line, found[0].code.as_str()), (2, "syntax"));
        assert!(found[0].error);
        assert_eq!(codes("if true; then echo hi", "bash"), vec!["syntax"]);
    }

    #[test]
    fn risks_are_found() {
        assert_eq!(codes("cp $file /tmp", "bash"), vec!["S001"]);
        assert!(codes("rm -rf \"$DIR\"/*", "bash").contains(&"K001".to_string()));
    }

    #[test]
    fn the_shell_decides_what_is_valid() {
        let bash_only = "[[ -f \"$a\" ]] && echo yes";
        assert_eq!(codes(bash_only, "bash"), Vec::<String>::new());
        assert_eq!(codes(bash_only, "sh"), vec!["X001"]);
        assert_eq!(codes("for f (*.txt) print $f", "zsh"), Vec::<String>::new());
    }

    #[test]
    fn places_count_as_a_text_field_does() {
        // é is two bytes and one unit, 😀 four bytes and two units.
        let source = "echo é😀; cp $f /x";
        let found = findings(source, "bash");
        let at = source.split("$f").next().unwrap().encode_utf16().count() as u32;
        assert_eq!((found[0].start, found[0].end), (at, at + 2));
    }

    #[test]
    fn a_flood_of_findings_is_cut() {
        assert_eq!(
            findings(&"cp $a /x\n".repeat(500), "bash").len(),
            MAX_FINDINGS
        );
    }

    #[test]
    fn what_cannot_be_checked_is_refused_before_anything_starts() {
        let nowhere = Path::new("/nowhere");
        assert!(check(nowhere, "x", "python3")
            .unwrap_err()
            .contains("cannot be checked"));
        let long = "x".repeat(MAX_BYTES + 1);
        assert!(check(nowhere, &long, "sh")
            .unwrap_err()
            .contains("too long"));
        assert!(check(nowhere, "x", "sh")
            .unwrap_err()
            .contains("did not start"));
    }
}

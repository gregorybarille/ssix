//! A connection's environment variables: checked when saved, sent or typed
//! when a shell opens, and set for what runs in the background.

use crate::commands::ssh_keygen::unix_single_quote;
use crate::models::EnvVar;
use std::collections::HashSet;

const MAX_VARS: usize = 32;
const MAX_NAME: usize = 64;
/// In bytes, as typed. A server's terminal holds a line of 1024 bytes on macOS
/// and 4096 on Linux until the shell reads it, and drops the rest.
const MAX_VALUE: usize = 900;
const MAX_LINE: usize = 1000;
/// All of them, as typed. The terminal of a macOS server drops what comes past
/// about 1700 bytes before zsh reads, and the login command follows.
const MAX_TOTAL: usize = 1200;
/// Read-only in bash, or in zsh read-only or not plain text (`path` is a list
/// there): the `export` of one fails, with the others on its line, and ends
/// `sh`. Found by trying every parameter of an interactive zsh 5.9. A test of
/// `src/lib/env.ts` fails when its list differs.
const OF_THE_SHELL: &str = "\
    ARGC BASHOPTS BASH_VERSINFO EGID EUID GID HISTCMD LINENO PPID SHELLOPTS TTYIDLE UID \
    ZSH_EVAL_CONTEXT ZSH_SUBSHELL aliases argv builtins cdpath commands dis_aliases \
    dis_builtins dis_functions dis_functions_source dis_galiases dis_patchars dis_reswords \
    dis_saliases fignore fpath funcfiletrace funcsourcetrace funcstack functions \
    functions_source functrace galiases history historywords jobdirs jobstates jobtexts \
    keymaps mailpath manpath module_path modules nameddirs options parameters patchars path \
    pipestatus psvar reswords saliases signals status termcap terminfo userdirs usergroups \
    widgets zsh_eval_context zsh_scheduled_events";

/// Refuse what could not be set later. Mirrored by `envErrors` in `src/lib/env.ts`.
pub fn validate(vars: &[EnvVar]) -> Result<(), String> {
    if vars.len() > MAX_VARS {
        return Err(format!(
            "A connection can have at most {MAX_VARS} environment variables"
        ));
    }
    let mut seen = HashSet::new();
    let mut total = 0;
    for var in vars {
        let EnvVar { name, value } = var;
        if !valid_name(name) {
            return Err(format!(
                "\"{name}\" cannot name a variable: use letters, digits and _, not starting with a digit, at most {MAX_NAME}"
            ));
        }
        if OF_THE_SHELL.split(' ').any(|own| own == name) {
            return Err(format!("{name} belongs to the shell and cannot be set"));
        }
        if !seen.insert(name) {
            return Err(format!("The variable {name} is there twice"));
        }
        if value.chars().any(char::is_control) || unix_single_quote(value).len() - 2 > MAX_VALUE {
            return Err(format!(
                "The value of {name} must be {MAX_VALUE} characters or fewer, with no control characters"
            ));
        }
        total += assignment(var).len() + 1;
        if total > MAX_TOTAL {
            return Err(format!(
                "The environment variables must be {MAX_TOTAL} characters or fewer in all"
            ));
        }
    }
    Ok(())
}

fn valid_name(name: &str) -> bool {
    name.len() <= MAX_NAME
        && name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn assignment(var: &EnvVar) -> String {
    format!("{}={}", var.name, unix_single_quote(&var.value))
}

/// What is typed in a shell to set `vars`: as few lines as hold them. The
/// leading space keeps them out of the history of a shell set to honor it.
pub fn typed_exports(vars: &[EnvVar]) -> String {
    let mut lines: Vec<String> = Vec::new();
    for var in vars {
        let next = assignment(var);
        match lines.last_mut() {
            Some(line) if line.len() + 1 + next.len() <= MAX_LINE => {
                line.push(' ');
                line.push_str(&next);
            }
            _ => lines.push(format!(" export {next}")),
        }
    }
    lines.iter().map(|line| format!("{line}\n")).collect()
}

/// The start of an `sh` command line that sets `vars` for the rest of it.
pub fn sh_prefix(vars: &[EnvVar]) -> String {
    vars.iter()
        .map(|var| format!("export {}; ", assignment(var)))
        .collect()
}

/// PowerShell lines that set `vars` for the process.
pub fn powershell_lines(vars: &[EnvVar]) -> String {
    vars.iter()
        .map(|EnvVar { name, value }| {
            // PowerShell ends a '…' string on a typographic quote as well.
            let mut quoted = String::new();
            for c in value.chars() {
                if matches!(c, '\'' | '\u{2018}'..='\u{201b}') {
                    quoted.push(c);
                }
                quoted.push(c);
            }
            format!("$env:{name} = '{quoted}'\n")
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn var(name: &str, value: &str) -> EnvVar {
        EnvVar {
            name: name.into(),
            value: value.into(),
        }
    }

    #[test]
    fn what_could_not_be_set_is_refused() {
        let ok = [
            var("_A1", ""),
            var("PATH", "/bin"),
            var("http_proxy", "x"),
            var("HTTP_PROXY", &"é".repeat(450)),
        ];
        assert!(validate(&ok).is_ok());
        assert!(validate(&[var("A", &"x".repeat(800)), var("B", &"x".repeat(390))]).is_ok());
        for bad in [
            vec![var("", "x")],
            vec![var("1A", "x")],
            vec![var("A-B", "x")],
            vec![var("A;id", "x")],
            vec![var("É", "x")],
            vec![var(&"A".repeat(65), "x")],
            vec![var("A", "x\ny")],
            vec![var("A", "x\u{85}")],
            vec![var("A", &"x".repeat(901))],
            vec![var("A", &"'".repeat(226))],
            vec![var("A", &"\\".repeat(226))],
            vec![var("A", "1"), var("A", "2")],
            vec![var("UID", "5")],
            vec![var("status", "x")],
            vec![var("path", "x")],
            vec![var("A", &"x".repeat(800)), var("B", &"x".repeat(391))],
            (0..33).map(|n| var(&format!("A{n}"), "")).collect(),
        ] {
            assert!(validate(&bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn values_are_quoted_for_the_shell_that_reads_them() {
        let vars = [var("A", "it's $HOME"), var("B", "")];
        assert_eq!(typed_exports(&vars), " export A='it'\\''s $HOME' B=''\n");
        assert_eq!(sh_prefix(&vars), "export A='it'\\''s $HOME'; export B=''; ");
        assert_eq!(
            powershell_lines(&[var("A", "it's a \u{2019}")]),
            "$env:A = 'it''s a \u{2019}\u{2019}'\n"
        );
        assert_eq!(typed_exports(&[]) + &sh_prefix(&[]), "");
    }

    #[test]
    fn no_typed_line_is_longer_than_a_terminal_holds() {
        let vars = [
            var(&"A".repeat(MAX_NAME), &"x".repeat(MAX_VALUE)),
            var("B", &"y".repeat(200)),
        ];
        assert!(validate(&vars).is_ok());
        let typed = typed_exports(&vars);
        assert_eq!(typed.lines().count(), 2);
        assert!(typed.lines().all(|line| line.len() < 1024));
        assert_eq!(
            typed_exports(&[var("A", "1"), var("B", "2")])
                .lines()
                .count(),
            1
        );
    }
}

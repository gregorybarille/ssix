//! The check in its own process, started from the real program as the app does.

use std::path::Path;
use std::time::{Duration, Instant};

const SSIX: &str = env!("CARGO_BIN_EXE_ssix");

#[test]
fn the_program_checks_code_and_exits() {
    let found = ssix_lib::lint::check(Path::new(SSIX), "cp $file /tmp", "bash").unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].code, "S001");
    // More than a pipe holds.
    let long = format!("cp $file /tmp\n{}", "cp file /tmp\n".repeat(6_000));
    let found = ssix_lib::lint::check(Path::new(SSIX), &long, "bash").unwrap();
    assert_eq!(found.len(), 1);
}

#[test]
fn a_check_that_does_not_end_is_stopped() {
    // Shuck's time grows with the cube of the unquoted names: 7 s for 2,000 of them.
    let flood = "cp $file /tmp\n".repeat(8_000);
    let started = Instant::now();
    let error = ssix_lib::lint::check(Path::new(SSIX), &flood, "bash").unwrap_err();
    assert!(error.contains("took too long"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(8));
}

/// SSIX quit, or ended, during the check: nothing is left to stop it.
#[test]
fn a_check_nobody_waits_for_ends_by_itself() {
    use std::io::Write;
    let mut child = std::process::Command::new(SSIX)
        .args(["--ssix-lint-shell", "bash"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let flood = "cp $file /tmp\n".repeat(8_000);
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(flood.as_bytes()).unwrap();
    drop(stdin);
    let started = Instant::now();
    while child.try_wait().unwrap().is_none() {
        if started.elapsed() > Duration::from_secs(10) {
            let _ = child.kill();
            panic!("the check was still running");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

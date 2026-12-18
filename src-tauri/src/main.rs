// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by git, through SSIX, to ask its question: no window.
    if let Some(code) = ssix_lib::ran_as_git_askpass() {
        std::process::exit(code);
    }
    // Started by the app itself to check a snippet: no window, nothing of the user's is read.
    if ssix_lib::lint::ran_as_child() {
        return;
    }
    ssix_lib::run();
}

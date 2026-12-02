# ssh2 0.9.6, patched

The source of `ssh2` 0.9.6 from crates.io, used through `[patch.crates-io]` in
`src-tauri/Cargo.toml`, with one change:

- `src/util.rs`, `mkpath` on Windows: a name from the server that is not valid
  UTF-8 no longer panics (`str::from_utf8(bytes).unwrap()`). Release builds
  abort on a panic, so one such file name in a folder listing closed the app.
  Each byte that is not UTF-8 now becomes a lone surrogate (`U+DC00` + byte),
  so `Path::to_str` answers `None`, as it does on Unix.
- `src/lib.rs` exports `mkpath` as `server_path` so SSIX's tests can run it on
  every platform.

Upstream 0.9.7 still has the panic. Drop this folder and the `[patch]` entry
once a release fixes it. Until then `cargo update` does not move `ssh2`, and
`cargo audit` does not check it: watch its advisories by hand.

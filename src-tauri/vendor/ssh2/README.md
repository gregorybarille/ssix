# ssh2 0.9.6, patched

The source of `ssh2` 0.9.6 from crates.io, used through `[patch.crates-io]` in
`src-tauri/Cargo.toml`, with these changes:

- `src/util.rs`, `mkpath` on Windows: a name from the server that is not valid
  UTF-8 no longer panics (`str::from_utf8(bytes).unwrap()`). Release builds
  abort on a panic, so one such file name in a folder listing closed the app.
  Each byte that is not UTF-8 now becomes a lone surrogate (`U+DC00` + byte),
  so `Path::to_str` answers `None`, as it does on Unix.
- `src/lib.rs` exports `mkpath` as `server_path` so SSIX's tests can run it on
  every platform.
- `src/sftp.rs`: `Sftp::shutdown` can be called again after `EAGAIN`, on a session
  that does not block. It used to forget the SFTP session then, half shut down. SSIX
  shuts the Files view's SFTP down this way on a login that terminals share, which
  must never block (`Drop` makes the session blocking for the shutdown).
- `src/sftp.rs` and `src/session.rs`: `Sftp::half_sent` and `Session::sftp_half_sent`
  say whether the packet the session has half sent is the SFTP channel's, or one of
  an SFTP start left half way (the libssh2 patch below in `libssh2-sys`). On a
  shared login only what is its own may end the login when given up.
- `src/sftp.rs`: `Sftp::channel_write` and `Sftp::channel_read` reach the channel
  the SFTP subsystem runs on, for `commands/sftp/pipeline.rs`, which sends many
  requests without waiting for each answer.

Upstream 0.9.7 still has the panic. Drop this folder and the `[patch]` entry
once a release fixes it and gives access to the SFTP channel. Until then `cargo update` does not move `ssh2`, and
`cargo audit` does not check it: watch its advisories by hand.

# libssh2-sys 0.3.4, patched

The source of `libssh2-sys` 0.3.4 from crates.io with the libssh2 (1.11.2) it
builds, used through `[patch.crates-io]` in `src-tauri/Cargo.toml`. Of libssh2
only what the build and the license need is here. The changes, each marked `SSIX:`
in the code:

- `libssh2/src/packet.c` and `transport.c`: a server that renews its keys while
  much is on its way no longer crashes the app. `ssh2_packet_add()` runs the key
  exchange within the read of the server's request, and that reads on. When it came
  back with the next packet half read, the read it was within dropped that packet's
  buffer, and the next call wrote to address zero. Seen with
  OpenSSH 10.5 and several terminals on one login, and with one that prints and is
  pasted into: `live_a_server_that_renews_its_keys_keeps_every_terminal` and
  `live_a_server_that_renews_its_keys_keeps_a_terminal_that_prints_and_pastes`.
  OpenSSH renews them after about a gigabyte, or as its `RekeyLimit` says.
- `libssh2/src/transport.c`, `transport_send_existing()`: a packet half sent when the
  link ends is dropped. Only whoever began it could go on with it, and libssh2 refuses
  all others until then, reads included while keys are renewed: the other channels
  never saw the end, and kept a core busy. Not reported upstream.
- `libssh2/src/channel.c`: a window adjust that could not go out at once is counted
  as what it says, not as what the next caller asks for, and reading asks for no
  more where the window has become wide enough. Otherwise the two sides count
  differently, and the link ends with "Window adjust out of bounds".
- `libssh2/src/channel.c`, `sftp.c`, `libssh2_priv.h` and the two headers:
  `libssh2_channel_half_sent`, `libssh2_sftp_half_sent` and
  `libssh2_sftp_init_half_sent` say whether the packet the session has half sent
  is one of a channel's (every packet an SFTP channel sends goes from a buffer kept
  with it; a terminal's environment, X11 request and signal do not, and are not
  known), of an SFTP channel's, or of an SFTP start. The end of input is now kept with
  its channel, not on the stack, so it is known too, and any later call on the
  channel finishes it. The Files view on a login terminals share ends that login
  only for a packet of its own: `live_files_closed_during_a_paste_leaves_the_terminals`,
  `live_files_given_up_beside_a_paste_leaves_the_login`,
  `live_files_opened_slowly_beside_a_paste_leaves_the_login`. Not upstream: SSIX's
  own, kept with the rest of this copy.
- `build.rs` builds again when the C source changes, and does not run `git`.

## When to drop it

Kept only until a `libssh2-sys` release has the first and the last fix: without the
second, a lost link takes longer to show. Upstream they are, both open on 2026-12-17:

- the crash: https://github.com/libssh2/libssh2/pull/2754
- the window count: https://github.com/libssh2/libssh2/pull/2763, which does not cover
  the change to `ssh2_channel_read()` here

`.github/workflows/vendored-libssh2.yml` looks every Monday and fails when there is a
newer release than this copy. Then:

1. Take this folder and its `[patch.crates-io]` line out, run `cargo update -p
   libssh2-sys`, and run the live tests a few times, with `SSIX_LIVE_RENEWS` at a server whose `RekeyLimit` is 1M
   (port 2206 of `server-a`): the two named above and `live_what_the_server_may_send_is_counted_as_it_was_told`
   show the faults.
2. They pass: leave it out, and remove the workflow and what `docs/` says of the copy.
3. They fail: copy the new release over this folder, apply the changes again, and run
   the live tests.

Until then `cargo update` does not move it and `cargo audit` does not check it: a fix
that libssh2 publishes without a new `libssh2-sys` has to be noticed by hand.

# libssh2-sys 0.3.4, patched

The source of `libssh2-sys` 0.3.4 from crates.io with the libssh2 (1.11.2) it
builds, used through `[patch.crates-io]` in `src-tauri/Cargo.toml`. Of libssh2
only what the build and the license need is here. The changes, each marked `SSIX:`
in the code:

- `libssh2/src/packet.c` and `transport.c`: a server that renews its keys while
  much is on its way no longer crashes the app. `ssh2_packet_add()` runs the key
  exchange within the read of the server's request, and that reads on. When it came
  back with the next packet half read, the read it was within dropped that packet's
  buffer, and the next call wrote to address zero. Seen with several terminals on
  one login and OpenSSH 10.5; `live_a_server_that_renews_its_keys_keeps_every_terminal`
  shows it.
- `libssh2/src/channel.c`: a window adjust that could not go out at once is counted
  as what it says, not as what the next caller asks for, and reading asks for no
  more where the window has become wide enough. Otherwise the two sides count
  differently, and the link ends with "Window adjust out of bounds".
- `build.rs` builds again when the C source changes, and does not run `git`.

To update: copy the new release over this folder, apply the changes again unless it
has them, and run the live tests. Drop the folder and the `[patch]` entry once a
release has both. Until then `cargo update` does not move it, and `cargo audit` does
not check it: watch the advisories of libssh2 by hand.

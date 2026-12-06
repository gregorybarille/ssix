#!/usr/bin/env bash
# Run a command inside a D-Bus session with an unlocked gnome-keyring, so the
# app keeps the key of its secrets in the Secret Service as on a Linux desktop
# (spec 24). The throwaway password protects a keyring that lives only as long
# as this session. Needs the dbus and gnome-keyring packages.
set -euo pipefail
exec dbus-run-session -- bash -c \
  'echo -n e2e | gnome-keyring-daemon --unlock --components=secrets >/dev/null && exec "$@"' \
  ssix-e2e "$@"

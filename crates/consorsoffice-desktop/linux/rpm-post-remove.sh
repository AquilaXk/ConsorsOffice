#!/bin/sh
set -eu

# Tauri's RPM bundler registers /usr/lib/ConsorsOffice as a directory entry but emits nested
# resource files (pdf-fonts/NotoSansKR-OFL.txt) without directory entries for intermediate
# subdirectories. On full package removal ($1 = 0), remove empty unowned subdirectories so
# /usr/lib/ConsorsOffice is not left behind. Upgrades pass $1 >= 1 and leave files untouched.
if [ "${1:-}" = "0" ] && [ ! -L /usr/lib/ConsorsOffice ]; then
  if [ -d /usr/lib/ConsorsOffice/pdf-fonts ] && [ ! -L /usr/lib/ConsorsOffice/pdf-fonts ]; then
    rmdir /usr/lib/ConsorsOffice/pdf-fonts 2>/dev/null || true
  fi
  if [ -d /usr/lib/ConsorsOffice ]; then
    rmdir /usr/lib/ConsorsOffice 2>/dev/null || true
  fi
fi

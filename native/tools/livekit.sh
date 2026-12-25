#!/usr/bin/env bash
# Скачать livekit-server той же версии, что на сайте (docker-compose.prod.yml), и напечатать путь к нему.
#     QUAZAR_LIVEKIT=$(bash native/tools/livekit.sh /tmp/livekit) python native/tools/test_server.py
set -euo pipefail
dir="$1"
version=1.13.7
sum=6634aeeb2fb1366b6723708ae4320b9d5408106a4c63457c5e845ae3979c90e2
mkdir -p "$dir"
archive="$dir/livekit.tar.gz"
if [ ! -x "$dir/livekit-server" ]; then
  curl -fsSL --retry 3 -o "$archive" "https://github.com/livekit/livekit/releases/download/v$version/livekit_${version}_linux_amd64.tar.gz"
  echo "$sum  $archive" | sha256sum -c - >&2
  tar -xzf "$archive" -C "$dir" livekit-server
fi
echo "$dir/livekit-server"

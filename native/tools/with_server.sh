#!/usr/bin/env bash
# Запускает команду рядом с настоящим сервером Quazar на пустой базе:
#   bash native/tools/with_server.sh ./gradlew :core:jvmTest
# Адреса базы и Redis — в DATABASE_URL и REDIS_URL, интерпретатор с зависимостями backend — в PYTHON.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
log="$(mktemp)"
export MEDIA_ROOT="${MEDIA_ROOT:-$(mktemp -d)}" MEDIA_MIN_FREE_MB=1 PYTHONDONTWRITEBYTECODE=1
"${PYTHON:-python3}" "$root/native/tools/test_server.py" 8000 > "$log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null || true' EXIT
for _ in $(seq 60); do
  grep -q ready "$log" && break
  if ! kill -0 $server 2>/dev/null; then cat "$log"; exit 1; fi
  sleep 1
done
grep -q ready "$log" || { cat "$log"; echo "Сервер не запустился за минуту"; exit 1; }
"$@" || { code=$?; echo "--- журнал сервера ---"; tail -60 "$log"; exit $code; }

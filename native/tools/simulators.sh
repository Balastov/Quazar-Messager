#!/usr/bin/env bash
# Проверки приложения для iPhone и iPad в симуляторах: bash native/tools/with_server.sh bash native/tools/simulators.sh
# Только на одном: … simulators.sh iPhone или … simulators.sh iPad.
# Собрать заранее: xcodebuild build-for-testing … -derivedDataPath native/ios/build. Снимки экранов — native/ios/build/screens.
set -uo pipefail
cd "$(dirname "$0")/../ios"
# Самые новые iPhone и iPad из тех, что есть на этом Mac.
pick() {
  xcrun simctl list devices available -j | python3 -c '
import json, re, sys
found = [(tuple(map(int, re.findall(r"\d+", runtime))), d["name"], d["udid"]) for runtime, all in json.load(sys.stdin)["devices"].items() if "iOS" in runtime for d in all if re.fullmatch(sys.argv[1], d["name"])]
print("\t".join(max(found)[1:]))' "$1"
}
failed=0
for kind in 'iPhone \d+ Pro' 'iPad (Air|Pro) .*1[13].*'; do
  [[ "$kind" == "${1:-}"* ]] || continue
  IFS=$'\t' read -r name id <<< "$(pick "$kind")"
  echo "=== $name ==="
  # Сначала дождаться загрузки: пока симулятор готовится, Mac так занят, что запросы не укладываются в 30 секунд.
  xcrun simctl boot "$id" 2> /dev/null || true
  xcrun simctl bootstatus "$id" > /dev/null
  # После загрузки система ещё разбирает «Фото» и поиск: ждём, пока Mac освободится, но не дольше восьми минут.
  for _ in $(seq 48); do
    sleep 10
    sysctl -n vm.loadavg | awk -v cores="$(sysctl -n hw.ncpu)" '{ exit !($2 < cores * 1.5) }' && break
  done
  echo "загрузка: $(sysctl -n vm.loadavg)"
  result="build/$id.xcresult"; rm -rf "$result"
  xcodebuild test-without-building -project Quazar.xcodeproj -scheme Quazar -derivedDataPath build -destination "id=$id" \
    -parallel-testing-enabled NO -resultBundlePath "$result" > "build/$id.log" 2>&1 || failed=1
  grep -E "^Test [Cc]ase.*(passed|failed)|error:|Executed|\*\* TEST" "build/$id.log"
  # Что проверка делала перед сбоем: сорок последних шагов.
  python3 - "build/$id.log" <<'P'
import collections, sys
steps = collections.deque(maxlen=40)
for line in open(sys.argv[1], errors="replace"):
    if line.startswith("Test Case") and "started" in line: steps.clear()
    elif " t = " in line or line.startswith("приложение говорит"): steps.append(line.rstrip()[:200])
    elif ": error: " in line and steps: print("=== шаги перед сбоем", *steps, "=== конец шагов", sep="\n"); steps.clear()
P
  raw="build/raw-$id"; rm -rf "$raw"
  xcrun xcresulttool export attachments --path "$result" --output-path "$raw" > /dev/null && python3 - "$raw" build/screens <<'P'
import json, pathlib, re, shutil, sys
raw, out = map(pathlib.Path, sys.argv[1:]); out.mkdir(parents=True, exist_ok=True)
for test in json.loads((raw / "manifest.json").read_text()):
    for a in test["attachments"]:
        # К имени, которое дал тест, Xcode дописывает номер и код.
        name = re.sub(r"_\d+_[0-9A-F-]{36}", "", a["suggestedHumanReadableName"])
        # Остальное — то, что Xcode приложил к сбоям: имена там с кавычками, GitHub такие не принимает.
        shutil.copy(raw / a["exportedFileName"], out / re.sub(r'["<>|*?:\r\n/\\]', "", name)[:120])
        # Что было на экране при сбое: журнал читать быстрее, чем снимки.
        if name.startswith("Debug description"): print("---", test["testIdentifier"], name, (raw / a["exportedFileName"]).read_text(errors="replace")[:6000], sep="\n")
P
  # Экран в миг сбоя — прямо в журнал: base64 -d, и видно, что пошло не так, даже когда архив со снимками недоступен.
  for shot in build/screens/*-failed-*.png; do
    [[ -f "$shot" ]] || continue
    sips -s format jpeg -s formatOptions 50 -Z 900 "$shot" --out build/failed.jpg > /dev/null && { echo "=== снимок $(basename "$shot")"; base64 -i build/failed.jpg -b 1000; echo "=== конец снимка"; }
  done
  # Если приложение или расширение упало — где именно. Отчёт система дописывает не сразу.
  for crash in $(find ~/Library/Logs/DiagnosticReports -name 'Quazar*.ips' -mmin -60 2> /dev/null | sort -u | head -3); do
    echo "=== падение $(basename "$crash")"
    python3 - "$crash" <<'P'
import json, sys
report = json.loads(open(sys.argv[1]).read().split("\n", 1)[1])
print(report.get("exception"), report.get("termination"), report.get("asi"))
images = report.get("usedImages", [])
frames = report.get("lastExceptionBacktrace") or next((t["frames"] for t in report.get("threads", []) if t.get("triggered")), [])
for f in frames[:25]: print(" ", images[f["imageIndex"]].get("name") if f.get("imageIndex", -1) < len(images) else "?", f.get("symbol", "?"))
P
  done
  # Два симулятора сразу Mac тянет плохо.
  xcrun simctl shutdown "$id" 2> /dev/null || true
done
exit $failed

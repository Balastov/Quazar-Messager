#!/usr/bin/env bash
# Полная проверка приложения на эмуляторе: bash native/tools/emulator.sh <API> [готовый.apk]
# Снимки экранов складывает в native/android/build/emulator. Нужны Android SDK (ANDROID_HOME), KVM
# и запущенный test_server.py (см. with_server.sh).
set -euo pipefail
api="$1"; apk="${2:-}"
apk="${apk:+$(realpath "$apk")}"
cd "$(dirname "$0")/.."
out=android/build/emulator; mkdir -p "$out"
bin="$ANDROID_HOME/cmdline-tools/latest/bin"; adb="$ANDROID_HOME/platform-tools/adb"
image="system-images;android-$api;google_apis;x86_64"
# avdmanager и эмулятор без этого ищут устройства в разных папках.
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"; mkdir -p "$ANDROID_AVD_HOME"
yes 2>/dev/null | "$bin/sdkmanager" --install "$image" emulator platform-tools > /dev/null || true
echo no | "$bin/avdmanager" create avd --force -n quazar -k "$image" -d pixel_5 > /dev/null
"$ANDROID_HOME/emulator/emulator" -avd quazar -no-window -no-audio -no-boot-anim -no-snapshot -camera-front emulated -camera-back emulated -gpu swiftshader_indirect > "$out/emulator.log" 2>&1 &
emulator=$!
# adb без устройства ждёт вечно, поэтому всё — с пределом времени.
finish() {
  code=$?
  timeout 20 "$adb" logcat -d > "$out/logcat.txt" 2>/dev/null || true
  echo "--- не отвечали ---"; grep -E "ANR in |FATAL EXCEPTION" -A2 "$out/logcat.txt" | head -30 || true
  if [ $code -ne 0 ]; then
    echo "--- окно сверху ---"; timeout 10 "$adb" shell dumpsys window 2>/dev/null | grep -E "mCurrentFocus|mFocusedApp" || true
    [ -f "$out/release.xml" ] && grep -oE '(text|package)="[^"]+"' "$out/release.xml" | sort -u | head -30
    echo "--- эмулятор ---"; tail -30 "$out/emulator.log"
    echo "--- приложение ---"; grep -E "AndroidRuntime|TestRunner|System.err|quazar" "$out/logcat.txt" | tail -80 || true
  fi
  kill $emulator 2>/dev/null || true
}
trap finish EXIT
echo "Эмулятор запускается"
for _ in $(seq 140); do
  kill -0 $emulator 2>/dev/null || { echo "Эмулятор закрылся"; exit 1; }
  [ "$(timeout 10 "$adb" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
  sleep 3
done
[ "$(timeout 10 "$adb" shell getprop sys.boot_completed | tr -d '\r')" = 1 ] || { echo "Эмулятор не загрузился за 7 минут"; exit 1; }
echo "Эмулятор загрузился"
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do "$adb" shell settings put global $scale 0; done
# На медленной машине системные программы не успевают ответить, и окно «… не отвечает» закрывает наше приложение.
# Прячем только окна: сами зависания и падения, наши тоже, печатает finish.
"$adb" shell settings put global hide_error_dialogs 1
"$adb" shell input keyevent 82

# Проверки ставим и запускаем сами: Gradle после прогона удаляет приложение вместе со снимками.
"$adb" install -r -t android/build/outputs/apk/debug/android-debug.apk
"$adb" install -r -t android/build/outputs/apk/androidTest/debug/android-debug-androidTest.apk
timeout 480 "$adb" shell am instrument -w ru.quazarmsg.app.next.test/androidx.test.runner.AndroidJUnitRunner | tee "$out/tests.txt" || true
timeout 20 "$adb" logcat -d -s System.out | grep -E "Кружок:|ушли за" || true
"$adb" pull /sdcard/Android/data/ru.quazarmsg.app.next/files/screens "$out/" || true
# am instrument выходит с нулём и при упавших проверках.
grep -q '^OK (' "$out/tests.txt" || { echo "::error title=Android $api::Сценарий на эмуляторе не прошёл"; exit 1; }

# Та сборка, которую получат люди: ставится, открывается, показывает вход.
if [ -n "$apk" ]; then
  "$adb" uninstall ru.quazarmsg.app.next > /dev/null
  "$adb" install "$apk"
  "$adb" shell am start -W -n ru.quazarmsg.app.next/ru.quazarmsg.next.MainActivity
  for _ in $(seq 15); do
    sleep 2
    "$adb" exec-out uiautomator dump /dev/tty 2>/dev/null > "$out/release.xml" || true
    grep -q 'Войти по звонку' "$out/release.xml" && break
  done
  "$adb" exec-out screencap -p > "$out/release.png"
  grep -q 'Войти по звонку' "$out/release.xml" || { echo "::error title=Android $api::Готовая сборка не показала экран входа"; exit 1; }
fi
echo "Android $api: всё прошло"

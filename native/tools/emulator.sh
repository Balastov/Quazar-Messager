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
yes | "$bin/sdkmanager" --install "$image" emulator platform-tools > /dev/null || true
echo no | "$bin/avdmanager" create avd --force -n quazar -k "$image" -d pixel_5 > /dev/null
"$ANDROID_HOME/emulator/emulator" -avd quazar -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect > "$out/emulator.log" 2>&1 &
trap '"$adb" logcat -d > "$out/logcat.txt" 2>/dev/null || true; "$adb" emu kill > /dev/null 2>&1 || true' EXIT
echo "Эмулятор запускается"
timeout 420 "$adb" wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done'
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do "$adb" shell settings put global $scale 0; done
"$adb" shell input keyevent 82

# Проверки ставим и запускаем сами: Gradle после прогона удаляет приложение вместе со снимками.
"$adb" install -r -t android/build/outputs/apk/debug/android-debug.apk
"$adb" install -r -t android/build/outputs/apk/androidTest/debug/android-debug-androidTest.apk
timeout 480 "$adb" shell am instrument -w ru.quazarmsg.app.next.test/androidx.test.runner.AndroidJUnitRunner | tee "$out/tests.txt" || true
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

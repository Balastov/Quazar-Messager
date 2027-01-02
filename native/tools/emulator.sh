#!/usr/bin/env bash
# Полная проверка приложения на эмуляторе: bash native/tools/emulator.sh <API> [готовый.apk]
# UPGRADE="прежнее.apk новое.apk следующее.apk" — вместо сценария проверить обновление поверх прежнего приложения (upgrade.mjs).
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
# Если OpenGL за видеокарту считает SwiftShader напрямую, эмулятор порой падает сам: на Android 15 на панели стикеров,
# на Android 8 в разных местах («device offline»). Поэтому рисуем через ANGLE.
gpu=swangle_indirect
# Экран вчетверо меньше точек, но тех же размеров в dp: рисует его процессор, и запись с камеры на Android 15
# порой не укладывалась во время.
config="$ANDROID_AVD_HOME/quazar.avd/config.ini"
sed -i -E '/^(hw\.lcd\.(width|height|density)|skin\.(name|path))[ =]/d' "$config"
printf 'hw.lcd.width=540\nhw.lcd.height=1170\nhw.lcd.density=220\nskin.name=540x1170\nskin.path=540x1170\n' >> "$config"
# Со своими двумя ядрами и двумя гигабайтами Android 15 сам не помещался в память и вытеснял наше приложение.
"$ANDROID_HOME/emulator/emulator" -avd quazar -no-window -no-audio -no-boot-anim -no-snapshot -memory 4096 -cores 4 -camera-front emulated -camera-back emulated -gpu "$gpu" > "$out/emulator.log" 2>&1 &
emulator=$!
# adb без устройства ждёт вечно, поэтому всё — с пределом времени.
finish() {
  code=$?
  sleep 1; kill ${log:-} ${load:-} 2>/dev/null || true
  echo "--- не отвечали ---"; grep -E "ANR in |FATAL EXCEPTION" -A2 "$out/logcat.txt" | head -30 || true
  if [ $code -ne 0 ]; then
    kill -0 $emulator 2>/dev/null || echo "Эмулятор закрылся сам, посреди проверки"
    echo "--- шаги ---"; grep "System.out: Шаг" "$out/logcat.txt" | tail -5 || true
    echo "--- процессор ---"; tail -100 "$out/top.txt" 2>/dev/null || true
    echo "--- перед концом ---"; tail -40 "$out/logcat.txt" | cut -c1-220 || true
    echo "--- окно сверху ---"; timeout 10 "$adb" shell dumpsys window 2>/dev/null | grep -E "mCurrentFocus|mFocusedApp" || true
    [ -f "$out/release.xml" ] && grep -oE '(text|package)="[^"]+"' "$out/release.xml" | sort -u | head -30
    echo "--- звук и видео ---"; grep -E "NuPlayer|MediaPlayer|MediaCodec|CCodec|AudioTrack|AudioFlinger|MediaFocusControl" "$out/logcat.txt" | tail -60 | cut -c1-200 || true
    echo "--- падение в библиотеках ---"; grep -E " F (DEBUG|libc) " "$out/logcat.txt" | head -40 | cut -c1-200 || true
    echo "--- звонки ---"; grep -E "QuazarCall|LiveKit" "$out/logcat.txt" | grep -vE ":\s+at " | tail -150 | cut -c1-300 || true
    echo "--- LiveKit на сервере ---"; grep -E "WARN|ERROR|participant (active|closing)|negotiat|full reconnect" "${TMPDIR:-/tmp}/quazar-livekit.log" 2>/dev/null | sed -E 's/"[A-Za-z]*Candidates": \[("[^"]*"(, )?)*\](, )?//g' | tail -30 | cut -c1-900 || true
    echo "--- эмулятор ---"; tail -30 "$out/emulator.log"
    echo "--- приложение ---"; grep -E "AndroidRuntime|TestRunner|System.err|quazar" "$out/logcat.txt" | tail -80 || true
  fi
  kill $emulator ${site:-} 2>/dev/null || true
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
# Журнал пишем сразу: если эмулятор упадёт, спросить его будет уже нельзя.
"$adb" logcat > "$out/logcat.txt" 2>/dev/null & log=$!
for scale in window_animation_scale transition_animation_scale animator_duration_scale; do "$adb" shell settings put global $scale 0; done
# На медленной машине системные программы не успевают ответить, и окно «… не отвечает» закрывает наше приложение.
# Прячем только окна: сами зависания и падения, наши тоже, печатает finish.
"$adb" shell settings put global hide_error_dialogs 1
"$adb" shell input keyevent 82
# Программы Google после запуска обновляются и качают своё; на Android 8 запросы нашего приложения из-за этого порой
# шли по 15 секунд. Проверкам они не нужны, кроме сервисов Google на новом Android: там настоящий Firebase.
extra="com.google.android.apps.messaging com.google.android.googlequicksearchbox com.android.vending"
[ "$api" -ge 35 ] || extra="$extra com.google.android.gms"
for app in $extra; do "$adb" shell pm disable-user --user 0 $app > /dev/null 2>&1 || true; done
# Кто занимал процессор: пригодится, если что-то не успеет.
( while sleep 10; do date +%T; timeout 10 "$adb" shell top -b -n 1 -m 6 2>/dev/null | tail -7 | cut -c1-120; done ) > "$out/top.txt" & load=$!

if [ -n "${UPGRADE:-}" ]; then
  timeout 900 node tools/upgrade.mjs $UPGRADE "$out" || { echo "::error title=Android $api::Обновление поверх прежнего приложения не прошло"; exit 1; }
  exit 0
fi

# Wi-Fi эмулятора (netsim) порой не поднимается вместе с системой: тогда не отвечают ни наш сервер, ни Firebase.
# Ждём сервер; через полминуты без связи перещёлкиваем Wi-Fi. Не помогло — причину видно в журнале сразу.
online() { [ "$(timeout 10 "$adb" shell 'echo | nc -w 3 10.0.2.2 8000 > /dev/null 2>&1 && echo ok' | tr -d '\r')" = ok ]; }
linked=
for try in $(seq 30); do
  if online; then linked=1; echo "Сервер отвечает эмулятору, попытка $try"; break; fi
  [ $((try % 10)) -ne 0 ] || { echo "Связи нет, перещёлкиваем Wi-Fi"; "$adb" shell svc wifi disable; sleep 2; "$adb" shell svc wifi enable; }
  sleep 3
done
[ -n "$linked" ] || { echo "Эмулятор так и не увидел сервер"; "$adb" shell ip addr || true; }

# Проверки ставим и запускаем сами: Gradle после прогона удаляет приложение вместе со снимками.
"$adb" install -r -t android/build/outputs/apk/debug/android-debug.apk
"$adb" install -r -t android/build/outputs/apk/androidTest/debug/android-debug-androidTest.apk
timeout 780 "$adb" shell am instrument -w ru.quazarmsg.app.next.test/androidx.test.runner.AndroidJUnitRunner | tee "$out/tests.txt" || true
grep -E "System.out: .*(Кружок:|Кадры:|Видео:|  (out|in)bound-rtp|Адрес:|ушли за|Долго:|  в )" "$out/logcat.txt" || true
"$adb" pull /sdcard/Android/data/ru.quazarmsg.app.next/files/screens "$out/" || true
# am instrument выходит с нулём и при упавших проверках.
grep -q '^OK (' "$out/tests.txt" || { echo "::error title=Android $api::Сценарий на эмуляторе не прошёл"; exit 1; }

# Звонки и Комната с сайтом: SITE=1, собранный сайт на порту 3000 и Chrome (см. site_call.mjs).
if [ "${SITE:-}" = 1 ]; then
  node tools/site_call.mjs "$out/site" > "$out/site.log" 2>&1 & site=$!
  for _ in $(seq 60); do grep -q 1-ready "$out/site.log" && break; kill -0 $site 2>/dev/null || break; sleep 1; done
  grep -q 1-ready "$out/site.log" || { cat "$out/site.log"; echo "::error title=Android $api::Сайт для звонка не открылся"; exit 1; }
  timeout 300 "$adb" shell am instrument -w -e site 1 -e class ru.quazarmsg.next.JourneyTest#callsWithTheSite ru.quazarmsg.app.next.test/androidx.test.runner.AndroidJUnitRunner | tee "$out/site-tests.txt" || true
  touch "$out/site/heard" # Сайт ждёт этого, чтобы выйти из Комнаты не раньше приложения.
  "$adb" pull /sdcard/Android/data/ru.quazarmsg.app.next/files/screens "$out/" || true
  grep -q '^OK (' "$out/site-tests.txt" && wait $site || { cat "$out/site.log"; echo "::error title=Android $api::Звонок между приложением и сайтом не прошёл"; exit 1; }
  cat "$out/site.log"
fi

# Та сборка, которую получат люди: ставится, открывается, показывает вход.
# WebRTC в ней только для ARM, как у телефонов; эмулятор x86_64 умеет такое на новых Android.
if [ -n "$apk" ] && [ "$api" -ge 35 ]; then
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

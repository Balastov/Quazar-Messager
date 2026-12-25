# Код открыт, прятать имена незачем, а отчёты об ошибках с ними читаются.
-dontobfuscate

# audioswitch исключён нарочно (build.gradle.kts): звуком управляет CallAudio, этот код LiveKit у нас не зовётся.
-dontwarn com.twilio.audioswitch.**

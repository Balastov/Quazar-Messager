package ru.quazarmsg.next;

import io.livekit.android.webrtc.peerconnection.RTCThreadToken;
import io.livekit.android.webrtc.peerconnection.RTCThreadUtilsKt;
import kotlin.Unit;

/**
 * Поток, на котором LiveKit открывает и закрывает WebRTC. Для Kotlin он внутренний (internal), поэтому здесь Java:
 * если LiveKit его уберёт, сборка остановится и мы об этом узнаем.
 */
final class RtcThread {
    private static final RTCThreadToken ALWAYS = () -> false;

    /** Выполнить после всего, что LiveKit уже поставил в очередь. */
    static void then(Runnable action) {
        RTCThreadUtilsKt.executeOnRTCThread(ALWAYS, () -> { action.run(); return Unit.INSTANCE; });
    }

    private RtcThread() {}
}

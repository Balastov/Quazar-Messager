/**
 * Мой микрофон и динамики — для списков участников у тех, кто не в комнате. LiveKit сообщает об этом
 * только тем, кто внутри, поэтому серверу говорим сами.
 *
 * Правило одно: то, что сервер показывает обо мне, не совпало с тем, что есть, — отправляем. Оно
 * же срабатывает после входа (сервер узнаёт о нас не сразу) и после перезапуска сервера.
 */
import { starsApi } from "../api/stars";
import { useStarsStore } from "../store/stars";
import { useVoiceStore } from "../store/voice";

/** Кнопкой щёлкают туда-сюда: каждое изменение уходит всей Звезде, поэтому ждём, пока успокоится. */
const SETTLE_MS = 400;

type Voice = ReturnType<typeof useVoiceStore.getState>;

/** Что должны видеть остальные. null — я не в комнате. */
export function myQuiet(
  v: Pick<Voice, "status" | "listenOnly" | "micUnavailable" | "micOn" | "deafened" | "keys">
): { mic_off: boolean; sound_off: boolean } | null {
  if (v.status !== "connected") return null;
  return {
    // «Только слушать» — микрофона нет ни у кого. Рация — микрофон включают на каждую фразу:
    // выключенным его не считаем, иначе значок мигал бы у всей Звезды.
    mic_off: !v.listenOnly && (v.micUnavailable || v.deafened || (!v.keys.ptt && !v.micOn)),
    sound_off: v.deafened,
  };
}

/** Следить, пока человек вошёл в аккаунт (MessengerPage). Возвращает отписку. */
export function trackQuiet(userId: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Чего сервер обо мне ещё не знает; null — всё верно или сказать некому. */
  const news = () => {
    const voice = useVoiceStore.getState();
    const quiet = myQuiet(voice);
    if (!quiet || !voice.starId || !voice.channelId) return null;
    const seen = useStarsStore.getState().details[voice.starId]?.voice?.[voice.channelId]?.find((p) => p.user_id === userId);
    // Сервера старой версии ещё не умеют (mic_off нет вовсе).
    if (!seen || seen.mic_off === undefined) return null;
    if (seen.mic_off === quiet.mic_off && !!seen.sound_off === quiet.sound_off) return null;
    return { starId: voice.starId, channelId: voice.channelId, quiet };
  };

  const check = () => {
    if (timer !== undefined || !news()) return;
    timer = setTimeout(() => {
      timer = undefined;
      const now = news();
      // Не дошло — повторим при следующем изменении в комнате.
      if (now) void starsApi.shareQuiet(now.starId, now.channelId, now.quiet).catch(() => {});
    }, SETTLE_MS);
  };

  const unsubscribe = [useVoiceStore.subscribe(check), useStarsStore.subscribe(check)];
  check();
  return () => {
    unsubscribe.forEach((off) => off());
    clearTimeout(timer);
  };
}

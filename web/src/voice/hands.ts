/**
 * «Поднять руку» в Комнате и на Планете. Рука видна и слышна всем внутри; опускает её сам человек
 * или его речь (longTalk.ts): заговорил и говорит 5 секунд — слово уже дали.
 *
 * Поднята ли моя рука, решает приложение (voice.handUp), сервер рассылает её остальным. Показывает сервер
 * обо мне не то — отправляем снова (вход, перезапуск сервера, не дошло), как в shareQuiet.
 */
import { starsApi } from "../api/stars";
import { playStarSound } from "../sounds/starSounds";
import { useStarsStore } from "../store/stars";
import { useVoiceStore } from "../store/voice";
import { LongTalk } from "./longTalk";

/** Сервер ещё не ответил рассылкой или запрос не дошёл — раньше не повторяем. */
const RETRY_MS = 3000;

/** Следить, пока человек вошёл в аккаунт (MessengerPage). Возвращает отписку. */
export function trackHands(userId: string): () => void {
  const talk = new LongTalk(() => useVoiceStore.getState().setHand(false));
  let retry: ReturnType<typeof setTimeout> | undefined;
  let sent: string | null = null;
  // Чьи руки уже видели — и в какой комнате: при входе о поднятых раньше не сигналим.
  let place: string | null = null;
  let seen = new Set<string>();

  const check = () => {
    const voice = useVoiceStore.getState();
    if (voice.status === "idle" || !voice.starId || !voice.channelId) {
      place = null;
      sent = null;
      clearTimeout(retry);
      retry = undefined;
      talk.reset();
      return;
    }
    if (voice.handUp) talk.update(voice.peers.some((p) => p.isLocal && p.speaking && p.micOn));
    else talk.reset();
    if (voice.status !== "connected") return;

    const here = useStarsStore.getState().details[voice.starId]?.voice?.[voice.channelId];
    if (!here) return;
    const hands = new Set(here.filter((p) => p.hand && p.user_id !== userId).map((p) => p.user_id));
    if (place === voice.channelId && !voice.deafened && [...hands].some((id) => !seen.has(id))) void playStarSound("hand");
    place = voice.channelId;
    seen = hands;

    const me = here.find((p) => p.user_id === userId);
    // Меня ещё не видно или сервер прежней версии (hand нет вовсе).
    if (!me || me.hand === undefined || me.hand === voice.handUp) return;
    const news = `${voice.channelId}:${voice.handUp}`;
    if (retry !== undefined && sent === news) return;
    clearTimeout(retry);
    sent = news;
    retry = setTimeout(() => { retry = undefined; check(); }, RETRY_MS);
    void starsApi.raiseHand(voice.starId, voice.channelId, voice.handUp).catch(() => {});
  };

  const unsubscribe = [useVoiceStore.subscribe(check), useStarsStore.subscribe(check)];
  check();
  return () => {
    unsubscribe.forEach((off) => off());
    clearTimeout(retry);
    talk.reset();
  };
}

import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { Orbit, X } from "lucide-react";
import { useAuthStore } from "../../store/auth";
import { useCallStore } from "../../store/call";
import { useStarsStore } from "../../store/stars";
import { useVoiceStore } from "../../store/voice";
import { clearLastPlace, readLastPlace, type LastPlace } from "../../store/lastPlace";
import { presenceName } from "./rules";
import { plural } from "./repeat";
import type { StarDetail } from "../../api/stars";
import s from "../DesktopDownload.module.css";

/** Кто сейчас в комнате, кроме меня (после закрытия приложения сервер ещё может числить там и меня). */
function othersIn(detail: StarDetail, place: LastPlace, me: string) {
  return (detail.voice?.[place.channelId] ?? []).filter((p) => p.user_id !== me);
}

/** «Аня, Глеб и ещё 2» или «3 человека», если имена скрыты («Скрывать, кто в комнате»). */
export function peopleText(names: string[], hidden: number): string {
  const shown = names.slice(0, 3).join(", ");
  const rest = names.length - Math.min(names.length, 3) + hidden;
  if (!shown) return `${rest} ${plural(rest, "человек", "человека", "человек")}`;
  return rest > 0 ? `${shown} и ещё ${rest}` : shown;
}

/**
 * Закрыли приложение, будучи в Комнате или на Планете, — при следующем входе на этом устройстве
 * предлагаем вернуться, пока там кто-то есть (не дольше 12 часов). Карточка в углу, не мешает.
 */
export default function ReturnToPlace() {
  const me = useAuthStore((st) => st.user?.id);
  const [place, setPlace] = useState(() => readLastPlace(me));
  const detail = useStarsStore((st) => (place ? st.details[place.starId] : undefined));
  const voice = useVoiceStore((st) => st.status);
  const call = useCallStore((st) => st.phase);
  const titleId = useId();

  useEffect(() => {
    if (place && !useStarsStore.getState().details[place.starId]) void useStarsStore.getState().refreshStar(place.starId);
  }, [place]);
  const channel = detail?.channels.find((c) => c.id === place?.channelId);
  const others = place && me && detail ? othersIn(detail, place, me) : [];
  // Комнаты больше нет, все разошлись или человек сам куда-то вошёл — предлагать нечего.
  const gone = !!place && !!detail && (!channel || others.length === 0);
  const busy = voice !== "idle" || (call !== "idle" && call !== "ended");
  useEffect(() => {
    if (!place) return;
    if (gone) { clearLastPlace(); setPlace(null); }
    else if (voice !== "idle") setPlace(null);
  }, [place, gone, voice]);

  if (!place || !me || !detail || !channel || gone || busy) return null;
  const work = detail.kind === "work";
  const visible = others.filter((p) => !p.hidden);
  const names = visible.map((p) => presenceName(detail, p));
  const dismiss = () => { clearLastPlace(); setPlace(null); };
  const back = () => {
    const { starId, channelId } = place;
    dismiss();
    void useStarsStore.getState().openChannelLink(starId, channelId);
    void useVoiceStore.getState().join(starId, channelId);
  };
  return createPortal(
    <aside className={s.offer} role="dialog" aria-labelledby={titleId} data-return-to-place>
      <button type="button" className={s.close} aria-label="Не возвращаться" onClick={dismiss}><X size={16} /></button>
      <Orbit size={26} className={s.symbol} aria-hidden />
      <h2 id={titleId}>{work ? `Вернуться в Комнату «${channel.name}»?` : `Вернуться на Планету «${channel.name}»?`}</h2>
      <p>Вы были {work ? "в ней" : "на ней"}, когда закрыли Quazar. Звезда «{detail.name}».</p>
      <p>Сейчас там: {peopleText(names, others.length - visible.length)}.</p>
      <div className={s.actions}>
        <button type="button" className={s.primary} onClick={back}>Вернуться</button>
        <button type="button" className={s.secondary} onClick={dismiss}>Не сейчас</button>
      </div>
    </aside>,
    document.body,
  );
}

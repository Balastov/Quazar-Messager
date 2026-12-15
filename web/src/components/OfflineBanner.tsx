import { useEffect, useState } from "react";
import { socket } from "../ws/socket";
import { requestReconnect } from "../offline/connection";
import s from "./OfflineBanner.module.css";

/** Столько без связи с сервером — уже не обычное переподключение, а повод сказать об этом. */
export const OFFLINE_AFTER_MS = 6000;

/**
 * Связи с сервером нет (интернета нет, или он есть, а quazar-msg.ru недоступен): Quazar открылся из
 * сохранённой копии, а не висит белым экраном, — говорим, что показано сохранённое и что новое
 * придёт само. Связь вернулась — плашка уходит.
 */
export default function OfflineBanner() {
  const [offline, setOffline] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; if (!socket.isOpen()) setOffline(true); }, OFFLINE_AFTER_MS);
    };
    const update = (open: boolean) => {
      if (!open) { wait(); return; }
      clearTimeout(timer);
      timer = undefined;
      setOffline(false);
      setHidden(false);
    };
    update(socket.isOpen());
    const off = socket.onStatus(update);
    const net = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", net);
    window.addEventListener("offline", net);
    return () => {
      clearTimeout(timer);
      off();
      window.removeEventListener("online", net);
      window.removeEventListener("offline", net);
    };
  }, []);

  if (!offline || hidden) return null;
  return (
    <div className={s.banner} role="status">
      <div className={s.text}>
        <strong>{online ? "Нет связи с сервером Quazar" : "Нет интернета"}</strong>
        <span className={s.hint}>Показываем сохранённое. Новые сообщения придут, когда связь вернётся.</span>
      </div>
      <button type="button" className={s.retry} onClick={requestReconnect}>Повторить</button>
      <button type="button" className={s.close} aria-label="Скрыть" title="Скрыть" onClick={() => setHidden(true)}>✕</button>
    </div>
  );
}

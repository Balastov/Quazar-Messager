import { useEffect, useState } from "react";
import { requestReconnect } from "../offline/connection";
import { useConnectionStore, watchConnection } from "../offline/status";
import s from "./OfflineBanner.module.css";

/**
 * Связи с сервером нет (интернета нет, или он есть, а quazar-msg.ru недоступен): Quazar открылся из
 * сохранённой копии, а не висит белым экраном, — говорим, что показано сохранённое и что написанное
 * уйдёт само. Связь вернулась — плашка уходит.
 */
export default function OfflineBanner() {
  const offline = useConnectionStore((st) => st.offline);
  const [hidden, setHidden] = useState(false);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);

  useEffect(() => watchConnection(), []);
  useEffect(() => { if (!offline) setHidden(false); }, [offline]);
  useEffect(() => {
    const net = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", net);
    window.addEventListener("offline", net);
    return () => {
      window.removeEventListener("online", net);
      window.removeEventListener("offline", net);
    };
  }, []);

  if (!offline || hidden) return null;
  return (
    <div className={s.banner} role="status">
      <div className={s.text}>
        <strong>{online ? "Нет связи с сервером Quazar" : "Нет интернета"}</strong>
        <span className={s.hint}>Показываем сохранённое. Написанное уйдёт само, когда связь вернётся.</span>
      </div>
      <button type="button" className={s.retry} onClick={requestReconnect}>Повторить</button>
      <button type="button" className={s.close} aria-label="Скрыть" title="Скрыть" onClick={() => setHidden(true)}>✕</button>
    </div>
  );
}

import { useEffect, useState } from "react";
import { starsApi, type StarMessage, type StarReaders } from "../../api/stars";
import { socket } from "../../ws/socket";
import UserAvatar from "../UserAvatar";
import Dialog from "./Dialog";
import { apiError } from "./rules";
import s from "./Constellation.module.css";
import w from "./Work.module.css";
import { compareNames } from "../../utils/profile";
import { useStarDisplayName } from "./StarProfiles";

/** Ответы в ветке события о прочтении не шлют — список обновляем и так. */
export const STAR_READERS_POLL_MS = 15_000;

/**
 * Кто прочитал сообщение Спутника, чата комнаты или ветки и кто ещё нет — видят все, кто видит канал.
 * Время не показываем: сервер знает только, до какого сообщения человек дочитал.
 */
export default function StarReadersDialog({ message, onClose }: { message: StarMessage; onClose: () => void }) {
  const displayName = useStarDisplayName();
  const [readers, setReaders] = useState<StarReaders | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      const current = ++request;
      starsApi
        .messageReaders(message.star_id, message.channel_id, message.id)
        .then((data) => { if (active && current === request) { setReaders(data); setError(null); } })
        .catch((err) => { if (active && current === request) setError(apiError(err, "Не удалось загрузить")); });
    };
    load();
    const off = socket.on((event) => {
      if (event.type !== "star_channel_reads" || (event as { channel_id?: string }).channel_id !== message.channel_id) return;
      clearTimeout(timer);
      timer = setTimeout(load, 300);
    });
    const poll = setInterval(load, STAR_READERS_POLL_MS);
    return () => { active = false; clearTimeout(timer); clearInterval(poll); off(); };
  }, [message.star_id, message.channel_id, message.id]);

  const list = (title: string, people: StarReaders["read"]) => (
    <>
      <h4 className={w.sectionTitle}>
        {title} · {people.length}
      </h4>
      {people.length ? (
        <div className={w.peopleList}>
          {[...people].sort((a, b) => compareNames(displayName(a), displayName(b))).map((u) => (
            <div key={u.id} className={w.person}>
              <UserAvatar username={displayName(u)} avatarUrl={u.avatar_url} size="sm" />
              {displayName(u)}
            </div>
          ))}
        </div>
      ) : (
        <p className={s.hint}>Никого</p>
      )}
    </>
  );

  return (
    <Dialog title="Кто прочитал" onClose={onClose}>
      {error && <div className={s.error}>{error}</div>}
      {!readers && !error && <p className={s.hint}>Загрузка…</p>}
      {readers && (
        <>
          {list("Прочитали", readers.read)}
          {list("Ещё не прочитали", readers.unread)}
          <p className={s.hint}>
            {message.thread_id
              ? "Ответ в ветке: считаем тех, кто в ветке, — автора, ответивших и подписанных."
              : "Прочитал — значит, дочитал ленту до этого сообщения."}
          </p>
        </>
      )}
    </Dialog>
  );
}

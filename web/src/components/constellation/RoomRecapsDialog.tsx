import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import Mark from "./Mark";
import { createPortal } from "react-dom";
import { meetingRecapsApi, type RoomRecapItem } from "../../api/meetingRecaps";
import type { StarChannel, StarDetail } from "../../api/stars";
import Dialog from "./Dialog";
import MeetingRecapDialog from "./MeetingRecapDialog";
import { apiError } from "./rules";
import s from "./Constellation.module.css";
import r from "./MeetingRecapDialog.module.css";

function meetingTime(start: string, end?: string | null) {
  const format = (iso: string) => new Date(iso).toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" });
  return end ? `${format(start)} — ${format(end)}` : format(start);
}

export default function RoomRecapsDialog({ detail, room, onClose }: {
  detail: StarDetail;
  room: StarChannel;
  onClose: () => void;
}) {
  const [recapId, setRecapId] = useState<string | null>(null);
  if (recapId) return <MeetingRecapDialog key={recapId} detail={detail} roomId={room.id}
    recapId={recapId} onClose={() => setRecapId(null)} />;
  return createPortal(<RoomRecapList detail={detail} room={room} onChoose={setRecapId} onClose={onClose} />, document.body);
}

function RoomRecapList({ detail, room, onChoose, onClose }: {
  detail: StarDetail;
  room: StarChannel;
  onChoose: (id: string) => void;
  onClose: () => void;
}) {
  const [page, setPage] = useState<Awaited<ReturnType<typeof meetingRecapsApi.listRoom>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let active = true;
    setError(null);
    void meetingRecapsApi.listRoom(detail.id, room.id)
      .then((result) => { if (active) setPage(result); })
      .catch((cause) => { if (active) setError(apiError(cause, "Не удалось открыть список итогов")); });
    return () => { active = false; };
  }, [detail.id, room.id, attempt]);

  const loadMore = async () => {
    const last: RoomRecapItem | undefined = page?.items[page.items.length - 1];
    if (!last || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const next = await meetingRecapsApi.listRoom(detail.id, room.id, last);
      setPage((current) => current && ({ ...current, items: [...current.items, ...next.items], has_more: next.has_more }));
    } catch (cause) {
      setError(apiError(cause, "Не удалось загрузить ещё итоги"));
    } finally {
      setLoadingMore(false);
    }
  };

  return <Dialog title="Итоги встреч" onClose={onClose}>
    <p className={s.hint}>{room.name}</p>
    {error && <div role="alert" className={s.error}>{error}{" "}
      {!page && <button type="button" className={s.secondary} onClick={() => setAttempt((value) => value + 1)}>Повторить</button>}
    </div>}
    {!page && !error && <div className={s.empty}>Загрузка…</div>}
    {page && <>
      {detail.rules_accepted !== false && <button className={s.primary} type="button" onClick={() => onChoose(crypto.randomUUID())}>Подвести итоги без брони</button>}
      {page.bookings.length > 0 && <section className={r.actions}>
        <h4 className={r.sectionTitle}>Недавние брони</h4>
        {page.bookings.map((item) => <button key={item.id} className={r.listItem} type="button" onClick={() => onChoose(item.id)}>
          <strong>{item.title}</strong>
          {item.starts_at && <span>{meetingTime(item.starts_at, item.ends_at)}</span>}
        </button>)}
      </section>}
      <section className={r.actions}>
        <h4 className={r.sectionTitle}>Сохранённые итоги</h4>
        {page.items.length === 0 && <p className={s.hint}>В этой Комнате пока нет итогов без записи.</p>}
        {page.items.map((item) => <button key={item.id} className={r.listItem} type="button" disabled={item.locked}
          title={item.locked ? "Закрытые итоги видят только участники встречи" : undefined} onClick={() => onChoose(item.id)}>
          <strong>{item.hidden && <><Mark icon={Lock} /> </>}{item.title}</strong>
          <span>{meetingTime(item.starts_at ?? item.created_at, item.ends_at)}</span>
        </button>)}
        {page.has_more && <button className={s.secondary} type="button" disabled={loadingMore} onClick={() => void loadMore()}>Показать ещё</button>}
      </section>
    </>}
  </Dialog>;
}

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { starTasksApi } from "../../api/starTasks";
import { useStarsStore } from "../../store/stars";
import { socket } from "../../ws/socket";
import Dialog from "./Dialog";
import BitrixTaskStatus from "./BitrixTaskStatus";
import { TASK_STATUS, taskDate } from "./StarTasksView";
import { apiError } from "./rules";
import s from "./Constellation.module.css";
import t from "./StarTasks.module.css";

export default function MyTasksDialog({ onClose }: { onClose: () => void }) {
  const [includeDone, setIncludeDone] = useState(false);
  const [page, setPage] = useState<Awaited<ReturnType<typeof starTasksApi.mine>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [moreLoading, setMoreLoading] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const offEvent = socket.on((event) => {
      if (event.type === "star_tasks_changed" || event.type === "star_removed") setRevision((value) => value + 1);
    });
    const offStatus = socket.onStatus((open) => {
      if (open) setRevision((value) => value + 1);
    });
    return () => { offEvent(); offStatus(); };
  }, []);

  useEffect(() => {
    const id = ++request.current;
    setError(null);
    setMoreLoading(false);
    void starTasksApi.mine(includeDone)
      .then((result) => { if (request.current === id) setPage(result); })
      .catch((cause) => { if (request.current === id) setError(apiError(cause, "Не удалось получить задачи")); });
    return () => { request.current++; };
  }, [includeDone, revision]);

  const loadMore = async () => {
    const last = page?.items[page.items.length - 1];
    if (!last || moreLoading) return;
    const id = request.current;
    setMoreLoading(true);
    setError(null);
    try {
      const result = await starTasksApi.mine(includeDone, last);
      if (request.current === id) setPage((current) => current && ({
        items: [...current.items, ...result.items], has_more: result.has_more,
      }));
    } catch (cause) {
      if (request.current === id) setError(apiError(cause, "Не удалось загрузить ещё задачи"));
    } finally {
      if (request.current === id) setMoreLoading(false);
    }
  };

  const selectTask = async (starId: string, taskId: string) => {
    try {
      await useStarsStore.getState().openTasks(starId, taskId);
      onClose();
    } catch (cause) {
      setError(apiError(cause, "Задача больше недоступна"));
    }
  };

  return createPortal(<Dialog title="Мои задачи" wide onClose={onClose}>
    <label className={t.mine}>
      <input type="checkbox" checked={includeDone} onChange={(event) => {
        setPage(null);
        setIncludeDone(event.target.checked);
      }} /> Показывать завершённые
    </label>
    {error && <div role="alert" className={s.error}>{error}{" "}
      <button type="button" className={s.secondary} onClick={() => setRevision((value) => value + 1)}>Повторить</button>
    </div>}
    {!page && !error && <div className={s.empty}>Загрузка…</div>}
    {page && <>
      {page.items.length === 0 && <p className={s.hint}>{includeDone ? "Вам пока ничего не назначено." : "У вас нет открытых задач."}</p>}
      <ul className={t.list}>
        {page.items.map((task) => <li key={task.id}>
          <button type="button" className={t.task} onClick={() => void selectTask(task.star_id, task.id)}>
            <span className={t.summary}>
              <strong>{task.title}</strong>
              <span className={t.metadata}><span>{task.star_name}</span>
                <span>{task.due_on ? taskDate(task.due_on) : "Без срока"}</span>
              </span>
            </span>
            <BitrixTaskStatus status={task.bitrix_status} />
            <span className={t.status} data-status={task.status}>{TASK_STATUS[task.status]}</span>
          </button>
        </li>)}
      </ul>
      {page.has_more && <button type="button" className={s.secondary} disabled={moreLoading} onClick={() => void loadMore()}>Показать ещё</button>}
    </>}
  </Dialog>, document.body);
}

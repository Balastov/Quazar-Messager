import { useEffect, useRef, useState } from "react";
import { CheckSquare2, Clock } from "lucide-react";
import { starTasksApi, type StarTask, type TaskStatus } from "../../api/starTasks";
import BitrixTaskStatus from "./BitrixTaskStatus";
import type { StarDetail } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { socket } from "../../ws/socket";
import { IconBack } from "../icons";
import { apiError } from "./rules";
import { useStarDisplayName } from "./StarProfiles";
import { estimateText, spentText } from "./taskHours";
import s from "./Constellation.module.css";
import t from "./StarTasks.module.css";

export const TASK_STATUS: Record<TaskStatus, string> = {
  open: "Открыта",
  in_progress: "В работе",
  done: "Готово",
};

export function taskDate(value: string) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  }).format(new Date(value + "T00:00:00Z"));
}

interface Props {
  detail: StarDetail;
  revision: number;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onBack?: () => void;
}

export default function StarTasksView({ detail, revision, onCreate, onSelect, onBack }: Props) {
  const nameOf = useStarDisplayName(detail);
  const myId = useAuthStore((state) => state.user?.id);
  const [mine, setMine] = useState(false);
  const [status, setStatus] = useState<TaskStatus | "">("");
  const [channelId, setChannelId] = useState("");
  const [tasks, setTasks] = useState<StarTask[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [moreLoading, setMoreLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const request = useRef(0);

  useEffect(() => {
    const offEvent = socket.on((event) => {
      if (event.type === "star_tasks_changed" && event.star_id === detail.id) setRefresh((value) => value + 1);
    });
    const offStatus = socket.onStatus((open) => {
      if (open) setRefresh((value) => value + 1);
    });
    return () => { offEvent(); offStatus(); };
  }, [detail.id]);

  const filters = { mine, status: status || undefined, channel_id: channelId || undefined };
  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    setMoreLoading(false);
    setError(null);
    void starTasksApi.list(detail.id, { mine, status: status || undefined, channel_id: channelId || undefined })
      .then(({ items, has_more }) => {
        if (request.current !== id) return;
        setTasks(items);
        setHasMore(has_more);
      })
      .catch((cause) => {
        if (request.current !== id) return;
        setTasks([]);
        setHasMore(false);
        setError(apiError(cause, "Не удалось загрузить задачи"));
      })
      .finally(() => {
        if (request.current === id) setLoading(false);
      });
    return () => { request.current++; };
  }, [detail.id, mine, status, channelId, revision, refresh]);

  const loadMore = async () => {
    const cursor = tasks[tasks.length - 1];
    if (!cursor || moreLoading) return;
    const id = ++request.current;
    setMoreLoading(true);
    setError(null);
    try {
      const page = await starTasksApi.list(detail.id, filters, cursor);
      if (request.current !== id) return;
      setTasks((current) => [...current, ...page.items]);
      setHasMore(page.has_more);
    } catch (cause) {
      if (request.current === id) setError(apiError(cause, "Не удалось загрузить ещё задачи"));
    } finally {
      if (request.current === id) setMoreLoading(false);
    }
  };

  const channels = detail.channels.filter((channel) => channel.kind === "satellite" && !channel.shared_from);
  const canCreate = detail.rules_accepted !== false
    && !detail.members.some((member) => member.user.id === myId && Date.parse(member.timeout_until ?? "") > Date.now());

  return (
    <div className={t.view}>
      <header className={s.channelHeader}>
        {onBack && <button type="button" className={s.iconBtn} onClick={onBack} aria-label="Назад"><IconBack /></button>}
        <div className={s.channelTitle}><span className={s.channelTitleName}>Задачи</span></div>
        {canCreate && <button type="button" className={s.primary} onClick={onCreate}>Новая задача</button>}
      </header>
      <div className={t.filters}>
        <label className={t.mine}><input type="checkbox" checked={mine} onChange={(event) => setMine(event.target.checked)} /> Назначено мне</label>
        <select className={s.input} aria-label="Фильтр по статусу" value={status} onChange={(event) => setStatus(event.target.value as TaskStatus | "")}>
          <option value="">Все статусы</option>
          {Object.entries(TASK_STATUS).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
        </select>
        <select className={s.input} aria-label="Фильтр по Спутнику" value={channelId} onChange={(event) => setChannelId(event.target.value)}>
          <option value="">Все Спутники</option>
          {channels.map((channel) => <option value={channel.id} key={channel.id}>{channel.name}</option>)}
        </select>
      </div>
      <div className={t.results} aria-busy={loading}>
        {error && <div role="alert" className={s.error}>{error}{" "}
          <button type="button" className={s.secondary} onClick={() => setRefresh((value) => value + 1)}>Повторить</button>
        </div>}
        {loading && <div className={s.empty}>Загрузка…</div>}
        {!loading && !error && tasks.length === 0 && <div className={s.empty}>{mine ? "Вам пока ничего не назначено" : "Нет задач по выбранным фильтрам"}</div>}
        {!loading && (
          <ul className={t.list}>
            {tasks.map((task) => {
              const person = detail.members.find((member) => member.user.id === task.assignee_id);
              const channel = channels.find((item) => item.id === task.channel_id);
              return <li key={task.id}>
                <button type="button" className={t.task} onClick={() => onSelect(task.id)}>
                  <CheckSquare2 size={19} aria-hidden />
                  <span className={t.summary}>
                    <strong>{task.title}</strong>
                    <span className={t.metadata}>
                      <span>{person ? nameOf(person.user) : task.assignee_id ? "Бывший участник" : "Без исполнителя"}</span>
                      {task.due_on && <span>{taskDate(task.due_on)}</span>}
                      {(task.spent_minutes > 0 || task.estimate_hours) && <span className={t.spent} title="Списано и оценка">
                        <Clock size={13} aria-hidden />
                        {task.spent_minutes > 0 && spentText(task.spent_minutes)}
                        {task.spent_minutes > 0 && task.estimate_hours && " из "}
                        {task.estimate_hours && estimateText(task.estimate_hours)}
                      </span>}
                      {channel && <span>#{channel.name}</span>}
                    </span>
                  </span>
                  <BitrixTaskStatus status={task.bitrix_status} />
                  <span className={t.status} data-status={task.status}>{TASK_STATUS[task.status]}</span>
                </button>
              </li>;
            })}
          </ul>
        )}
        {!loading && hasMore && <button type="button" className={s.secondary} disabled={moreLoading} onClick={() => void loadMore()}>Показать ещё</button>}
      </div>
    </div>
  );
}

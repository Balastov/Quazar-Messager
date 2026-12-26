import { useCallback, useEffect, useId, useState } from "react";
import { socket } from "../../ws/socket";
import { starTasksApi, type StarTask, type TaskFields, type TaskStatus } from "../../api/starTasks";
import type { StarChannel, StarDetail, StarMessage } from "../../api/stars";
import { plainPreview } from "../../chat/markdown";
import { useAuthStore } from "../../store/auth";
import { useStarsStore } from "../../store/stars";
import Dialog from "./Dialog";
import BitrixTaskStatus from "./BitrixTaskStatus";
import { apiError } from "./rules";
import { useStarDisplayName } from "./StarProfiles";
import { TASK_STATUS, taskDate } from "./StarTasksView";
import TaskTime, { TimePair } from "./TaskTime";
import { estimateFields, estimateHours, estimateText, MAX_ESTIMATE_HOURS } from "./taskHours";
import s from "./Constellation.module.css";
import t from "./StarTasks.module.css";

export function canCreateFromMessage(detail: StarDetail, channel: StarChannel | undefined, message: StarMessage): boolean {
  return detail.kind === "work" && detail.my_role !== "visitor" && detail.rules_accepted !== false
    && channel?.kind === "satellite" && !channel.shared_from && !channel.shared_with?.length
    && message.kind !== "system";
}

interface Props {
  detail: StarDetail;
  taskId?: string;
  source?: StarMessage;
  onClose: () => void;
  onSaved: (task: StarTask) => void;
}

export default function StarTaskDialog(props: Props) {
  const { detail, taskId, onClose } = props;
  const [task, setTask] = useState<StarTask | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!taskId) return;
    const unsubscribe = socket.on((event) => {
      if (event.type === "star_tasks_changed" && event.star_id === detail.id) setAttempt((value) => value + 1);
    });
    return () => { unsubscribe(); };
  }, [detail.id, taskId]);

  useEffect(() => {
    if (!taskId) return;
    let active = true;
    setError(null);
    void starTasksApi.get(detail.id, taskId)
      .then((result) => { if (active) setTask(result); })
      .catch((cause) => { if (active) setError(apiError(cause, "Не удалось открыть задачу")); });
    return () => { active = false; };
  }, [detail.id, taskId, attempt]);

  if (taskId && !task) return (
    <Dialog title="Задача" onClose={onClose}>
      {error ? <div role="alert" className={s.error}>{error}{" "}
        <button type="button" className={s.secondary} onClick={() => setAttempt((value) => value + 1)}>Повторить</button>
      </div> : <div className={s.empty}>Загрузка…</div>}
    </Dialog>
  );

  return <TaskEditor {...props} task={task} />;
}

function TaskEditor({ detail, source, task, onClose, onSaved }: Props & { task: StarTask | null }) {
  const myId = useAuthStore((state) => state.user?.id);
  const nameOf = useStarDisplayName(detail);
  const [requestId] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState(task?.title ?? plainPreview(source?.text ?? "").slice(0, 160));
  const [assignee, setAssignee] = useState(task?.assignee_id ?? "");
  const [due, setDue] = useState(task?.due_on ?? "");
  const [estimate, setEstimate] = useState(() => estimateFields(task?.estimate_hours));
  const [status, setStatus] = useState<TaskStatus>(task?.status ?? "open");
  const [channelId, setChannelId] = useState(source?.channel_id ?? task?.channel_id ?? "");
  const [unlogged, setUnlogged] = useState(false);
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Время списали или стёрли — напоминание о нём больше не нужно.
  const noteDraft = useCallback((pending: boolean) => { setUnlogged(pending); if (!pending) setError(null); }, []);

  const muted = detail.members.some((member) => member.user.id === myId && Date.parse(member.timeout_until ?? "") > Date.now());
  const canWrite = detail.rules_accepted !== false && !muted;
  const canManage = canWrite && (!task || task.created_by === myId || detail.my_role === "owner" || detail.my_role === "admin");
  const canChangeStatus = canWrite && !!task && (canManage || task.assignee_id === myId);
  const channels = detail.channels.filter((channel) => channel.kind === "satellite" && !channel.shared_from && !channel.shared_with?.length);
  const channel = detail.channels.find((item) => item.id === channelId);
  const assigneeMember = detail.members.find((member) => member.user.id === assignee);
  const assigneeLabel = assigneeMember ? nameOf(assigneeMember.user) : assignee ? "Бывший участник" : "Без исполнителя";
  const sourceId = task?.source_message_id ?? source?.id;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || (canManage && !title.trim()) || (!canManage && !canChangeStatus)) return;
    const estimated = estimateHours(estimate.days, estimate.hours);
    if (estimated && estimated > MAX_ESTIMATE_HOURS) return setError("Оценка не может быть больше 999 дней");
    if (unlogged) return setError("Время введено, но не списано. Нажмите «Списать» или очистите поля");
    setBusy(true);
    setError(null);
    try {
      if (!task) {
        const created = await starTasksApi.create(detail.id, {
          request_id: requestId, title: title.trim(), assignee_id: assignee || null, due_on: due || null,
          estimate_hours: estimated, channel_id: channelId || null, source_message_id: source?.id ?? null,
        });
        onSaved(created);
        return;
      }
      const changes: Partial<TaskFields> = {};
      if (canManage) {
        if (title.trim() !== task.title) changes.title = title.trim();
        if ((assignee || null) !== task.assignee_id) changes.assignee_id = assignee || null;
        if ((due || null) !== task.due_on) changes.due_on = due || null;
      }
      if (canChangeStatus) {
        if (status !== task.status) changes.status = status;
        if (estimated !== task.estimate_hours) changes.estimate_hours = estimated;
      }
      if (Object.keys(changes).length) onSaved(await starTasksApi.update(detail.id, task.id, changes));
      else onClose();
    } catch (cause) {
      setError(apiError(cause, "Не удалось сохранить задачу"));
    } finally {
      setBusy(false);
    }
  };

  const openSource = async () => {
    if (!task || !task.source_message_id || !task.channel_id) return;
    setError(null);
    try {
      await useStarsStore.getState().jumpTo({
        id: task.source_message_id, star_id: task.star_id,
        channel_id: task.channel_id, thread_id: task.source_thread_id,
      });
      onClose();
    } catch (cause) {
      setError(apiError(cause, "Не удалось открыть исходное сообщение"));
    }
  };

  return (
    <Dialog title={task ? "Задача" : "Новая задача"} onClose={() => { if (!busy) onClose(); }}>
      <form id={formId} className={s.list} onSubmit={(event) => void submit(event)}>
        {canManage ? (
          <label className={s.label}>Название
            <input className={s.input} value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={160} autoFocus={!task} />
          </label>
        ) : <h4 className={t.taskTitle}>{title}</h4>}

        <div className={t.formRow}>
          {canManage ? <>
            <label className={s.label}>Исполнитель
              <select className={s.input} value={assignee} onChange={(event) => setAssignee(event.target.value)}>
                <option value="">Без исполнителя</option>
                {assignee && !assigneeMember && <option value={assignee} disabled>Бывший участник</option>}
                {detail.members.map((member) => <option value={member.user.id} key={member.user.id}>{nameOf(member.user)}</option>)}
              </select>
            </label>
            <label className={s.label}>Срок
              <input className={`${s.input} ${t.date}`} type="date" value={due} onChange={(event) => setDue(event.target.value)} />
            </label>
          </> : <>
            <div className={s.label}>Исполнитель<strong>{assigneeLabel}</strong></div>
            <div className={s.label}>Срок<strong>{due ? taskDate(due) : "Без срока"}</strong></div>
          </>}
        </div>

        {(canManage || canChangeStatus) ? (
          <div className={s.label}>Оценка, дни и часы
            <div className={t.estimate}>
              <TimePair
                label="Оценка"
                first={{ name: "Дни", unit: "дд", length: 3, value: estimate.days, set: (days) => setEstimate((now) => ({ ...now, days })) }}
                second={{ name: "Часы", unit: "чч", length: 2, value: estimate.hours, set: (hours) => setEstimate((now) => ({ ...now, hours })) }}
              />
              <span className={s.hint}>Достаточно одного поля. День — 8 часов</span>
            </div>
          </div>
        ) : <div className={s.label}>Оценка<strong>{task?.estimate_hours ? estimateText(task.estimate_hours) : "Нет"}</strong></div>}

        {task && (canChangeStatus ? (
          <label className={s.label}>Статус
            <select className={s.input} value={status} onChange={(event) => setStatus(event.target.value as TaskStatus)}>
              {Object.entries(TASK_STATUS).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
            </select>
          </label>
        ) : <div className={s.label}>Статус<strong>{TASK_STATUS[status]}</strong></div>)}

        {task && (
          <div className={t.context}>
            <BitrixTaskStatus status={task.bitrix_status} withText />
            {task.bitrix_url && <a className={s.secondary} href={task.bitrix_url} target="_blank" rel="noopener noreferrer">
              Открыть задачу в Б24
            </a>}
            {task.bitrix_error && <span className={s.hint}>{task.bitrix_error}</span>}
          </div>
        )}
        {!task && !source && <label className={s.label}>Спутник
          <select className={s.input} value={channelId} onChange={(event) => setChannelId(event.target.value)}>
            <option value="">Без Спутника</option>
            {channels.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select>
        </label>}
        {channel && (task || source) && <div className={t.context}>
          <span>#{channel.name}</span>
          {sourceId && (task
            ? <button type="button" className={s.secondary} disabled={busy} onClick={() => void openSource()}>К исходному сообщению</button>
            : <span>Из сообщения</span>)}
        </div>}
      </form>
      {task && <TaskTime detail={detail} task={task} canLog={canWrite} onDraft={noteDraft} />}
      {error && <div role="alert" className={s.error}>{error}</div>}
      <div className={s.dialogActions}>
        <button type="button" className={s.secondary} disabled={busy} onClick={onClose}>{canManage || canChangeStatus ? "Отмена" : "Закрыть"}</button>
        {(canManage || canChangeStatus) && <button type="submit" form={formId} className={s.primary} disabled={busy || (canManage && !title.trim())}>
          {busy ? "Сохраняем…" : task ? "Сохранить" : "Создать задачу"}
        </button>}
      </div>
    </Dialog>
  );
}

import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import Mark from "./Mark";
import { createPortal } from "react-dom";
import { isAxiosError } from "axios";
import { meetingRecapsApi, type MeetingRecap, type MeetingRecapDraft, type RecapAction, type RecapTaskBitrix } from "../../api/meetingRecaps";
import type { TaskStatus } from "../../api/starTasks";
import { socket } from "../../ws/socket";
import { starsApi, type StarChannel, type StarDetail } from "../../api/stars";
import { useStarsStore } from "../../store/stars";
import BitrixTaskStatus from "./BitrixTaskStatus";
import Dialog from "./Dialog";
import { apiError } from "./rules";
import { useStarDisplayName } from "./StarProfiles";
import { TASK_STATUS, taskDate } from "./StarTasksView";
import RecapAiDraft from "./RecapAiDraft";
import RecapBulkBar from "./RecapBulkBar";
import { DUE_PRESETS, defaultDue, missingAssignees, withDefaultDue } from "./recapBulk";
import s from "./Constellation.module.css";
import r from "./MeetingRecapDialog.module.css";

interface Props {
  detail: StarDetail;
  recapId: string;
  roomId?: string;
  onClose: () => void;
}

const MAX_ACTIONS = 10;

function draftOf(value: MeetingRecap | null, defaultTitle: string): MeetingRecapDraft {
  return value ? { title: value.title, decisions: value.decisions, actions: value.actions } : { title: defaultTitle, decisions: "", actions: [] };
}

export default function MeetingRecapDialog(props: Props) {
  const { detail, recapId, roomId, onClose } = props;
  const [view, setView] = useState<Awaited<ReturnType<typeof meetingRecapsApi.get>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const refresh = () => {
    setView(null);
    setError(null);
    setAttempt((value) => value + 1);
  };

  useEffect(() => {
    let active = true;
    void meetingRecapsApi.get(detail.id, recapId, roomId)
      .then((result) => { if (active) setView(result); })
      .catch((cause) => { if (active) setError(apiError(cause, "Не удалось открыть итоги встречи")); });
    return () => { active = false; };
  }, [detail.id, recapId, roomId, attempt]);

  return createPortal(view
    ? <RecapEditor {...props} initial={view.recap} canEdit={view.can_edit} defaultTitle={view.default_title}
      initialHidden={view.hidden} canHide={view.can_hide} meetingRoomId={view.room_id}
      initialStatuses={view.task_statuses} initialBitrix={view.task_bitrix ?? {}} meetingStart={view.starts_at} meetingEnd={view.ends_at} onReload={refresh} />
    : <Dialog title="Итоги встречи" onClose={onClose}>
      {error ? <>
        <div className={s.error} role="alert">{error}</div>
        <button type="button" className={s.secondary} onClick={refresh}>Повторить</button>
      </> : <div className={s.empty}>Загрузка…</div>}
    </Dialog>, document.body);
}

function RecapEditor({
  detail, recapId, roomId, initial, initialStatuses, initialBitrix, defaultTitle, meetingStart, meetingEnd,
  canEdit, initialHidden, canHide, meetingRoomId, onClose, onReload,
}: Props & {
  initial: MeetingRecap | null;
  initialHidden: boolean;
  canHide: boolean;
  meetingRoomId: string | null;
  initialStatuses: Record<string, TaskStatus>;
  initialBitrix: Record<string, RecapTaskBitrix>;
  defaultTitle: string;
  meetingStart: string | null;
  meetingEnd: string | null;
  canEdit: boolean;
  onReload: () => void;
}) {
  const nameOf = useStarDisplayName(detail);
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(() => draftOf(initial, defaultTitle));
  const [statuses, setStatuses] = useState(initialStatuses);
  const [bitrix, setBitrix] = useState(initialBitrix);
  const linkedTasks = draft.actions.flatMap((action) => action.task_id ?? []).join(",");
  useEffect(() => {
    if (!linkedTasks) return;
    let active = true;
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      try {
        const view = await meetingRecapsApi.get(detail.id, recapId, roomId);
        if (active && current === request) {
          setStatuses(view.task_statuses);
          setBitrix(view.task_bitrix ?? {});
        }
      } catch {
        // При следующем событии или переподключении получим свежие статусы.
      }
    };
    void refresh();
    const offEvent = socket.on((event) => {
      if (event.type === "star_tasks_changed" && event.star_id === detail.id) void refresh();
    });
    const offStatus = socket.onStatus((open) => { if (open) void refresh(); });
    return () => { active = false; offEvent(); offStatus(); };
  }, [detail.id, recapId, roomId, linkedTasks]);

  const [channelId, setChannelId] = useState(initial?.published_channel_id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  // Пытались опубликовать, а у части поручений нет ответственного: подсветить их и объяснить зелёным.
  const [askAssignees, setAskAssignees] = useState(false);
  const togglePicked = (id: string) => setPicked((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  // Закрытая встреча. У итогов комнаты без записи меняется вместе с «Сохранить итоги», у записи — сразу.
  const [hidden, setHidden] = useState(initialHidden);
  const [savedHidden, setSavedHidden] = useState(initialHidden);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(saved, defaultTitle)) || (!!roomId && hidden !== savedHidden);
  const ready = !!draft.title.trim() && draft.actions.every((action) => !!action.title.trim());
  const canPublishText = !!draft.decisions.trim() || !!draft.actions.length;
  const hasPublication = !!saved?.published_message_id;
  const meetingRoom = detail.channels.find((channel) => channel.id === meetingRoomId && channel.kind === "planet");
  const channels = [
    // Спутник Комнаты, где прошла встреча, — первым.
    ...(meetingRoom ? [meetingRoom] : []),
    ...detail.channels.filter((channel) => channel.kind === "satellite" && (
      !channel.announcement || ((detail.my_role === "owner" || detail.my_role === "admin") && !channel.shared_from)
    )),
  ];
  const selected = channels.find((channel) => channel.id === channelId);
  const publishedChannel = detail.channels.find((channel) => channel.id === saved?.published_channel_id);
  const missing = missingAssignees(draft.actions);
  const showMissing = askAssignees && missing.length > 0;
  // Итоги, опубликованные до автосоздания задач: «Обновить публикацию» досоздаст задачи.
  const tasksPending = !!saved?.actions.some((action) => !action.task_id);
  const synced = hasPublication && !dirty && saved?.published_version === saved?.version && !tasksPending;

  const linkedCount = draft.actions.filter((action) => action.task_id).length;
  const replaceWarning = !saved && !dirty ? null : linkedCount
    ? "Поручения, по которым уже созданы задачи, уйдут из итогов, а сами задачи останутся."
    : "Текущие тема, решения и поручения будут заменены.";
  const applyAiDraft = (ai: MeetingRecapDraft) => {
    setDraft({ title: ai.title, decisions: ai.decisions, actions: withDefaultDue(ai.actions.map((action) => ({ ...action, task_id: null }))) });
    setPicked(new Set());
    setNotice(null);
    setError(null);
  };

  const canLeave = () => !busy && (!dirty || window.confirm("Выйти из редактора без сохранения изменений?"));

  const accept = (updated: MeetingRecap) => {
    setSaved(updated);
    setDraft(draftOf(updated, defaultTitle));
  };

  const persist = async () => {
    if (saved && !dirty) return saved;
    const updated = await meetingRecapsApi.save(detail.id, recapId, draft, saved?.version ?? 0, roomId, hidden);
    accept(updated);
    setSavedHidden(hidden);
    return updated;
  };

  const run = async (operation: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    setStale(false);
    try {
      await operation();
    } catch (cause) {
      setError(apiError(cause, fallback));
      setStale(isAxiosError(cause) && cause.response?.status === 409
        && String(cause.response.data?.detail ?? "").includes("свежую версию"));
    } finally {
      setBusy(false);
    }
  };

  const setAction = (id: string, fields: Partial<RecapAction>) => setDraft((current) => ({
    ...current, actions: current.actions.map((action) => action.id === id ? { ...action, ...fields } : action),
  }));

  const addAction = () => setDraft((current) => ({
    ...current,
    actions: [...current.actions, { id: crypto.randomUUID(), title: "", assignee_id: null, due_on: defaultDue(), task_id: null }],
  }));

  const removeAction = (id: string) => setDraft((current) => ({
    ...current, actions: current.actions.filter((action) => action.id !== id),
  }));
  useEffect(() => {
    const live = new Set(draft.actions.filter((action) => !action.task_id).map((action) => action.id));
    setPicked((current) => [...current].every((id) => live.has(id)) ? current : new Set([...current].filter((id) => live.has(id))));
  }, [draft.actions]);

  const save = () => run(async () => {
    await persist();
    setNotice("Итоги сохранены");
  }, "Не удалось сохранить итоги");

  const createTask = (id: string) => run(async () => {
    const current = await persist();
    accept(await meetingRecapsApi.createTask(detail.id, recapId, id, current.version, roomId));
    setNotice("Поручение добавлено в задачи");
  }, "Не удалось создать задачу");

  const createTasks = (ids: string[]) => run(async () => {
    let current = await persist();
    let created = 0;
    try {
      for (const id of ids) {
        if (current.actions.find((action) => action.id === id)?.task_id) continue;
        current = await meetingRecapsApi.createTask(detail.id, recapId, id, current.version, roomId);
        accept(current);
        created += 1;
      }
    } finally {
      if (created) setPicked(new Set());
    }
    setNotice(`Создано задач: ${created}`);
  }, "Не удалось создать все задачи");

  const publish = () => {
    if (missing.length) {
      setAskAssignees(true);
      setError(null);
      setNotice(null);
      document.querySelector<HTMLSelectElement>(`select[data-action-id="${missing[0]}"]`)?.focus();
      return;
    }
    void run(async () => {
      const current = await persist();
      const before = current.actions.filter((action) => action.task_id).length;
      const updated = await meetingRecapsApi.publish(detail.id, recapId, channelId, current.version, roomId);
      accept(updated);
      const created = updated.actions.filter((action) => action.task_id).length - before;
      const done = hasPublication ? "Публикация обновлена" : "Итоги опубликованы";
      setNotice(created > 0 ? `${done}. Создано задач: ${created}` : done);
    }, "Не удалось опубликовать итоги");
  };

  const toggleHidden = (next: boolean) => {
    if (roomId) {
      setHidden(next);
      return;
    }
    if (!next && !window.confirm("Открыть встречу? Запись, расшифровку и итоги снова увидят все, кто видит чат комнаты.")) return;
    void run(async () => {
      const recording = await starsApi.setRecordingHidden(detail.id, recapId, next);
      setHidden(!!recording.hidden);
      setSavedHidden(!!recording.hidden);
      setNotice(recording.hidden ? "Встреча закрыта" : "Встреча открыта для всех");
    }, next ? "Не удалось закрыть встречу" : "Не удалось открыть встречу");
  };

  const openTask = (taskId: string) => {
    if (!canLeave()) return;
    void run(async () => {
      await useStarsStore.getState().openTasks(detail.id, taskId);
      onClose();
    }, "Не удалось открыть задачу");
  };

  const openPublication = () => {
    if (!saved?.published_message_id || !publishedChannel || !canLeave()) return;
    void run(async () => {
      await useStarsStore.getState().jumpTo({ id: saved.published_message_id!, star_id: detail.id, channel_id: publishedChannel.id });
      onClose();
    }, "Не удалось открыть публикацию");
  };

  return (
    <Dialog title="Итоги встречи" wide className={r.dialog} onClose={() => { if (canLeave()) onClose(); }}>
      {meetingStart && meetingEnd && <p className={s.hint}>
        {new Date(meetingStart).toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" })}
        {" – "}{new Date(meetingEnd).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}
      </p>}
      {(canHide || (canEdit && roomId)) ? <label className={r.privacy}>
        <input type="checkbox" checked={hidden} disabled={busy} onChange={(event) => toggleHidden(event.target.checked)} />
        <span>
          <strong><Mark icon={Lock} /> Закрытая встреча</strong>
          <span className={s.hint}>{roomId
            ? "Итоги увидят только автор, организатор и участники брони, владелец Звезды и администратор Квазара."
            : "Запись, расшифровку и итоги увидят только участники записи, владелец Звезды и администратор Квазара."}</span>
        </span>
      </label> : hidden && <p className={s.hint}><Mark icon={Lock} /> Закрытая встреча: итоги видят только её участники.</p>}
      {canEdit && !roomId && <RecapAiDraft starId={detail.id} recordingId={recapId} autoApply={!saved && !dirty}
        replaceWarning={replaceWarning} disabled={busy} onApply={applyAiDraft} />}
      {!canEdit && !saved ? <p className={s.hint}>Итоги встречи пока не сохранены.</p> : (
        <>
          {canEdit ? <>
            <label className={s.label}>Тема встречи
              <input className={s.input} value={draft.title} maxLength={120} disabled={busy}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
            </label>
            <label className={s.label}>Решения
              <textarea className={s.input} value={draft.decisions} rows={4} maxLength={1400} disabled={busy}
                placeholder="Что решили на встрече?" onChange={(event) => setDraft({ ...draft, decisions: event.target.value })} />
            </label>
          </> : <>
            <h4 className={r.sectionTitle}>{draft.title}</h4>
            {draft.decisions && <div>
              <h4 className={r.sectionTitle}>Решения</h4>
              <p className={r.decisions}>{draft.decisions}</p>
            </div>}
          </>}

          {(canEdit || draft.actions.length > 0) && <section className={r.actions}>
            <div className={r.sectionHead}>
              <h4 className={r.sectionTitle}>Поручения</h4>
              {canEdit && <button type="button" className={s.secondary} onClick={addAction} disabled={busy || draft.actions.length >= MAX_ACTIONS}>
                Добавить поручение
              </button>}
            </div>
            {canEdit && draft.actions.length > 0 && <p className={s.hint}>
              При публикации по каждому поручению создаётся задача, её видят участники рабочей Звезды.
            </p>}
            {canEdit && draft.actions.length > 1 && <RecapBulkBar actions={draft.actions} members={detail.members} nameOf={nameOf}
              selected={picked} busy={busy} canCreate={ready} onSelectAll={(ids) => setPicked(new Set(ids))}
              onApply={(actions) => { setDraft((current) => ({ ...current, actions })); setNotice(null); }}
              onCreateTasks={(ids) => void createTasks(ids)} />}
            {draft.actions.map((action, index) => {
              const person = detail.members.find((member) => member.user.id === action.assignee_id);
              return <div key={action.id} className={r.action}>
                {canEdit ? <>
                  <div className={r.actionTitle}>
                  {draft.actions.length > 1 && <input type="checkbox" className={r.pick} aria-label={`Выбрать поручение ${index + 1}`}
                    checked={picked.has(action.id)} disabled={busy || !!action.task_id}
                    title={action.task_id ? "По поручению уже создана задача" : undefined}
                    onChange={() => togglePicked(action.id)} />}
                  <label className={s.label}>{`Поручение ${index + 1}`}
                    <input className={s.input} value={action.title} maxLength={160} disabled={busy}
                      placeholder="Что нужно сделать?" onChange={(event) => setAction(action.id, { title: event.target.value })} />
                  </label>
                  </div>
                  <div className={r.fields}>
                    <label className={s.label}>Исполнитель
                      <select className={`${s.input} ${showMissing && missing.includes(action.id) ? r.needsAssignee : ""}`}
                        aria-label={`Исполнитель поручения ${index + 1}`} data-action-id={action.id}
                        aria-invalid={showMissing && missing.includes(action.id) ? true : undefined}
                        value={action.assignee_id ?? ""} disabled={busy}
                        onChange={(event) => setAction(action.id, { assignee_id: event.target.value || null })}>
                        <option value="">Без исполнителя</option>
                        {!person && action.assignee_id && <option value={action.assignee_id} disabled>Бывший участник</option>}
                        {detail.members.map((member) => <option value={member.user.id} key={member.user.id}>{nameOf(member.user)}</option>)}
                      </select>
                    </label>
                    <label className={s.label}>Срок
                      <input className={`${s.input} ${r.date}`} type="date" aria-label={`Срок поручения ${index + 1}`}
                        value={action.due_on ?? ""} disabled={busy}
                        onChange={(event) => setAction(action.id, { due_on: event.target.value || null })} />
                    </label>
                  </div>
                  <div className={r.presets} role="group" aria-label={`Быстрый срок поручения ${index + 1}`}>
                    {DUE_PRESETS.map((preset) => {
                      const value = preset.value();
                      return <button type="button" key={preset.label} className={r.preset} disabled={busy}
                        aria-pressed={action.due_on === value} onClick={() => setAction(action.id, { due_on: value })}>
                        {preset.label}
                      </button>;
                    })}
                  </div>
                </> : <>
                  <strong>{action.title}</strong>
                  {(action.assignee_id || action.due_on) && <div className={r.actionMeta}>
                    {action.assignee_id && <span>{person ? nameOf(person.user) : "Бывший участник"}</span>}
                    {action.due_on && <span>{taskDate(action.due_on)}</span>}
                  </div>}
                </>}
                <div className={r.buttons}>
                  {action.task_id && statuses[action.task_id] && (
                    <span className={r.taskStatus} data-status={statuses[action.task_id]}>{TASK_STATUS[statuses[action.task_id]]}</span>
                  )}
                  {action.task_id && bitrix[action.task_id] && <BitrixTaskStatus status={bitrix[action.task_id].status} />}
                  {action.task_id && bitrix[action.task_id]?.url && <a className={s.secondary} href={bitrix[action.task_id].url!}
                    target="_blank" rel="noopener noreferrer">Задача в Б24</a>}
                  {action.task_id ? <button type="button" className={s.secondary} disabled={busy}
                    onClick={() => openTask(action.task_id!)}>Открыть задачу</button>
                    : canEdit && <button type="button" className={s.secondary} disabled={busy || !ready}
                      onClick={() => void createTask(action.id)}>Создать задачу</button>}
                  {canEdit && <button type="button" className={s.secondary} disabled={busy}
                    onClick={() => removeAction(action.id)}>Убрать поручение</button>}
                </div>
              </div>;
            })}
          </section>}

          {(canEdit || publishedChannel) && <section className={r.publication}>
            <h4 className={r.sectionTitle}>Публикация</h4>
            {canEdit && <label className={s.label}>Спутник для публикации
              <select className={s.input} aria-label="Спутник для публикации" value={channelId} disabled={busy || hasPublication}
                onChange={(event) => setChannelId(event.target.value)}>
                <option value="">Выберите Спутник</option>
                {publishedChannel && !selected && <option value={publishedChannel.id}>{channelLabel(publishedChannel)}</option>}
                {channels.map((channel) => <option value={channel.id} key={channel.id}>
                  {channelLabel(channel)}{channel.shared_from || channel.shared_with?.length ? " · общий" : ""}
                </option>)}
              </select>
            </label>}
            {canEdit && selected && <p className={s.hint}>
              {hidden
                ? "Встреча закрыта: в сообщении будет только «Итоги закрытой встречи», сами итоги откроют её участники."
                : selected.kind === "planet"
                  ? "Итоги появятся в Спутнике Комнаты — их увидят те, кто может в неё войти."
                  : selected.shared_from || selected.shared_with?.length
                    ? "Текст увидят участники подключённых Звёзд. Запись и расшифровка останутся в Комнате."
                    : "В Спутнике появится текст итогов. Запись и расшифровка останутся в Комнате."}
            </p>}
            {hasPublication && publishedChannel && <button type="button" className={s.secondary} disabled={busy}
              onClick={openPublication}>К публикации: {channelLabel(publishedChannel)}</button>}
          </section>}

          {canEdit && showMissing && <div className={r.assigneeNotice} role="alert">
            {missing.length === 1 ? "У одного поручения не выбран исполнитель." : `У ${missing.length} поручений не выбран исполнитель.`}
            {" "}Выберите исполнителя или уберите такие поручения: при публикации по каждому поручению создаётся задача.
          </div>}
          {error && <div className={s.error} role="alert">{error}{" "}
            {stale && <button type="button" className={s.secondary} onClick={() => { if (canLeave()) onReload(); }}>Загрузить свежую версию</button>}
          </div>}
          {notice && <p className={s.hint} role="status">{notice}</p>}
          {canEdit && <div className={r.buttons}>
            <button type="button" className={s.secondary} disabled={busy || !ready || (!!saved && !dirty)}
              onClick={() => void save()}>Сохранить итоги</button>
            <button type="button" className={s.primary} disabled={busy || !ready || !canPublishText || !selected || synced}
              onClick={publish}>{hasPublication ? "Обновить публикацию" : "Опубликовать"}</button>
          </div>}
        </>
      )}
    </Dialog>
  );
}

function channelLabel(channel: StarChannel): string {
  return channel.kind === "planet" ? `Спутник Комнаты «${channel.name}»` : `#${channel.name}`;
}

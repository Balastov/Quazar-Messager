import { useEffect, useRef, useState } from "react";
import type { RecapAction } from "../../api/meetingRecaps";
import type { StarDetail } from "../../api/stars";
import { applyBulk, defaultDue, type BulkChange } from "./recapBulk";
import s from "./Constellation.module.css";
import r from "./MeetingRecapDialog.module.css";

const KEEP = "__keep";

interface Props {
  actions: RecapAction[];
  members: StarDetail["members"];
  nameOf: (user: StarDetail["members"][number]["user"]) => string;
  selected: ReadonlySet<string>;
  busy: boolean;
  canCreate: boolean;
  onSelectAll: (ids: string[]) => void;
  onApply: (actions: RecapAction[]) => void;
  onCreateTasks: (ids: string[]) => void;
}

/** Общие исполнитель и срок для выбранных поручений (ничего не выбрано — для всех). */
export default function RecapBulkBar({ actions, members, nameOf, selected, busy, canCreate, onSelectAll, onApply, onCreateTasks }: Props) {
  const [assignee, setAssignee] = useState(KEEP);
  const [due, setDue] = useState(() => defaultDue());
  const [onlyEmpty, setOnlyEmpty] = useState(true);
  const selectAll = useRef<HTMLInputElement>(null);

  const open = actions.filter((action) => !action.task_id);
  const targets = selected.size ? open.filter((action) => selected.has(action.id)) : open;
  const allSelected = open.length > 0 && open.every((action) => selected.has(action.id));
  const someSelected = selected.size > 0 && !allSelected;
  useEffect(() => { if (selectAll.current) selectAll.current.indeterminate = someSelected; }, [someSelected]);

  const change: BulkChange = {
    assignee_id: assignee === KEEP ? undefined : assignee || null,
    due_on: due || undefined,
    onlyEmpty,
  };
  const next = applyBulk(actions, new Set(targets.map((action) => action.id)), change);
  const changed = next.filter((action, index) => action !== actions[index]
    && (action.assignee_id !== actions[index].assignee_id || action.due_on !== actions[index].due_on)).length;
  const withTasks = actions.length - open.length;

  return <div className={r.bulk} role="group" aria-label="Массовая правка поручений">
    <div className={r.bulkHead}>
      <label className={r.check}>
        <input ref={selectAll} type="checkbox" checked={allSelected} disabled={busy || !open.length}
          onChange={() => onSelectAll(allSelected ? [] : open.map((action) => action.id))} />
        Выбрать все
      </label>
      <span className={r.bulkScope}>{selected.size
        ? `Выбрано: ${targets.length}`
        : "Ничего не выбрано — изменения применятся ко всем поручениям"}</span>
    </div>
    <div className={r.fields}>
      <label className={s.label}>Исполнитель
        <select className={s.input} aria-label="Исполнитель для выбранных поручений" value={assignee} disabled={busy}
          onChange={(event) => setAssignee(event.target.value)}>
          <option value={KEEP}>Не менять</option>
          <option value="">Без исполнителя</option>
          {members.map((member) => <option value={member.user.id} key={member.user.id}>{nameOf(member.user)}</option>)}
        </select>
      </label>
      <label className={s.label}>Срок
        <input className={`${s.input} ${r.date}`} type="date" aria-label="Срок для выбранных поручений"
          value={due} disabled={busy} onChange={(event) => setDue(event.target.value)} />
      </label>
      <label className={s.label}>Что менять
        <select className={s.input} aria-label="Что менять" value={onlyEmpty ? "empty" : "all"} disabled={busy}
          onChange={(event) => setOnlyEmpty(event.target.value === "empty")}>
          <option value="empty">Только пустые</option>
          <option value="all">Заменить все</option>
        </select>
      </label>
    </div>
    <div className={r.buttons}>
      <button type="button" className={s.primary} disabled={busy || !changed} onClick={() => onApply(next)}>
        {changed ? `Применить (${changed})` : "Применить"}
      </button>
      {targets.length > 0 && <button type="button" className={s.secondary} disabled={busy || !canCreate}
        onClick={() => onCreateTasks(targets.map((action) => action.id))}>
        {`Создать задачи (${targets.length})`}
      </button>}
    </div>
    {withTasks > 0 && <p className={s.hint}>Поручения с созданными задачами не меняются: правка итогов задачу не обновит.</p>}
  </div>;
}

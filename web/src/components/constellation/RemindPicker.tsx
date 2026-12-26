import { useState } from "react";
import { describeRemind, missedRemind, pluralOf, REMIND_MAX_COUNT, REMIND_PRESETS, REMIND_UNITS, remindLabel, sortRemind,
  type Remind, type RemindUnit } from "./remind";
import s from "./Constellation.module.css";
import r from "./RemindPicker.module.css";

/** «Когда напомнить»: сколько угодно готовых вариантов и свои. value null — как обычно (usual). */
export default function RemindPicker({ value, usual, startsAt, onChange }: {
  value: Remind;
  usual: number[];
  /** Начало события, мс: подсказать, что какое-то напоминание уже опоздало. */
  startsAt?: number;
  onChange: (value: Remind) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [amount, setAmount] = useState("30");
  const [unit, setUnit] = useState<RemindUnit>("minutes");
  const chosen = value ?? usual;
  const options = sortRemind([...REMIND_PRESETS, ...chosen]);
  const n = Math.round(Number(amount));
  const valid = n >= 1 && n <= REMIND_UNITS[unit].max;
  const full = chosen.length >= REMIND_MAX_COUNT;
  const missed = startsAt === undefined ? [] : missedRemind(value, usual, startsAt);

  const toggle = (minutes: number) =>
    onChange(sortRemind(chosen.includes(minutes) ? chosen.filter((m) => m !== minutes) : [...chosen, minutes]));
  const add = () => {
    if (!valid) return;
    onChange(sortRemind([...chosen, n * REMIND_UNITS[unit].minutes]));
    setAdding(false);
  };

  return (
    <div className={s.label} role="group" aria-label="Когда напомнить">
      <span className={r.head}>
        Когда напомнить
        {value !== null && (
          <button type="button" className={r.usual} title={`Как обычно: ${describeRemind(null, usual)}`} onClick={() => onChange(null)}>
            Как обычно
          </button>
        )}
      </span>
      <div className={r.chips}>
        {options.map((m) => {
          const on = chosen.includes(m);
          return (
            <button key={m} type="button" aria-pressed={on} disabled={!on && full} className={on ? `${r.chip} ${r.on}` : r.chip} onClick={() => toggle(m)}>
              {on && <span aria-hidden>✓ </span>}
              {remindLabel(m)}
            </button>
          );
        })}
        <button type="button" className={`${r.chip} ${r.own}`} aria-expanded={adding} disabled={full} onClick={() => setAdding(!adding)}>
          + Своё время
        </button>
      </div>
      {adding && !full && (
        <div className={r.custom}>
          За
          <input
            className={s.input}
            type="number"
            min={1}
            max={REMIND_UNITS[unit].max}
            value={amount}
            autoFocus
            aria-label="За сколько напомнить"
            onChange={(e) => setAmount(e.target.value)}
            onKeyDown={(e) => {
              // Enter добавляет напоминание, а не отправляет всю форму.
              if (e.key !== "Enter") return;
              e.preventDefault();
              add();
            }}
          />
          <select className={s.select} value={unit} aria-label="Минуты, часы или дни" onChange={(e) => setUnit(e.target.value as RemindUnit)}>
            <option value="minutes">{pluralOf(n || 0, "минуту", "минуты", "минут")}</option>
            <option value="hours">{pluralOf(n || 0, "час", "часа", "часов")}</option>
            <option value="days">{pluralOf(n || 0, "день", "дня", "дней")}</option>
          </select>
          <button type="button" className={`${s.secondary} ${s.small}`} disabled={!valid} onClick={add}>
            Добавить
          </button>
        </div>
      )}
      {adding && !full && !valid && <span className={s.checkHint}>От 1 минуты до 30 дней</span>}
      {chosen.length === 0 && <span className={s.checkHint}>Напоминаний не будет</span>}
      {missed.length > 0 && (
        <span className={s.checkHint}>
          Уже не успеет: {missed.map((m) => remindLabel(m).toLowerCase()).join(", ")}
        </span>
      )}
    </div>
  );
}

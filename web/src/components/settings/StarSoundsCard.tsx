import { playStarSound, type StarSoundEvent } from "../../sounds/starSounds";
import { useUiStore } from "../../store/ui";
import s from "../SettingsView.module.css";

const STAR_SOUNDS: [StarSoundEvent, string][] = [
  ["enter", "Вход"],
  ["leave", "Выход"],
  ["peerJoin", "Кто-то вошёл"],
  ["peerLeave", "Кто-то вышел"],
  ["knock", "Стук"],
  ["invite", "Приглашение"],
  ["recordOn", "Включили запись"],
  ["recordOff", "Запись остановлена"],
];

/** Звуки Созвездия: вход и выход с Планеты, стук, приглашения, запись. */
export default function StarSoundsCard() {
  const starSounds = useUiStore((st) => st.starSounds);
  const setStarSounds = useUiStore((st) => st.setStarSounds);
  return (
    <section className={s.card}>
      <h3 className={s.sectionTitle}>Звуки Созвездия</h3>
      <label className={s.toggle}>
        <input
          type="checkbox"
          checked={starSounds}
          onChange={(e) => {
            setStarSounds(e.target.checked);
            if (e.target.checked) void playStarSound("peerJoin", { force: true });
          }}
        />
        <span className={s.toggleUi} />
        <span className={s.toggleLabel}>Вход и выход, стук, приглашения</span>
      </label>
      <div className={s.rowBtns}>
        {STAR_SOUNDS.map(([event, label]) => (
          <button
            key={event}
            type="button"
            className={`${s.secondary} ${s.soundBtn}`}
            onClick={() => void playStarSound(event, { force: true })}
            title="Прослушать"
          >
            ▶ {label}
          </button>
        ))}
      </div>
    </section>
  );
}

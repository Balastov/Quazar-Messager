import { Gamepad2 } from "lucide-react";
import { useEffect, useState } from "react";
import { desktop } from "../../platform/desktop";
import {
  addCustomGame,
  gamesSupported,
  removeCustomGame,
  setGameShare,
  useGamesStore,
} from "../../platform/games";
import Dialog from "../constellation/Dialog";
import c from "../constellation/Constellation.module.css";
import s from "../SettingsView.module.css";
import g from "./GamesSettings.module.css";

/** «Играет в …»: показывать ли, своя игра для программ, которых Quazar не знает. Только в приложении для компьютера. */
export default function GamesSettings() {
  const bridge = desktop();
  const share = useGamesStore((st) => st.share);
  const custom = useGamesStore((st) => st.custom);
  const current = useGamesStore((st) => st.current);
  const [adding, setAdding] = useState(false);
  if (!bridge) return null;
  if (!gamesSupported(bridge)) {
    return (
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Во что я играю</h3>
        <p className={s.hint}>Обновите приложение Quazar для компьютера — в новой версии рядом с вашим именем может быть «Играет в …».</p>
      </section>
    );
  }
  return (
    <section className={s.card}>
      <h3 className={s.sectionTitle}>Во что я играю</h3>
      <label className={s.toggle}>
        <input type="checkbox" checked={share === "on"} onChange={(e) => setGameShare(e.target.checked ? "on" : "off")} />
        <span className={s.toggleUi} />
        <span className={s.toggleLabel}>Показывать, во что я играю</span>
      </label>
      <p className={s.hint}>
        Рядом с вашим именем будет «Играет в …» — его видят контакты, собеседники и участники ваших Звёзд,
        пока вы в сети. Quazar узнаёт игры Steam и популярные игры сам; список программ на компьютере
        никуда не отправляется — только название игры. При «Не беспокоить» игра не видна.
      </p>
      {share === "on" && current && (
        <p className={g.now}><Gamepad2 size={15} aria-hidden /> Сейчас: {current.name}</p>
      )}
      {share !== "off" && (
        <>
          {custom.length > 0 && (
            <ul className={g.list} aria-label="Мои игры">
              {custom.map((game) => (
                <li key={game.exe} className={g.item}>
                  <span className={g.itemName}>{game.name} <span className={g.exe}>· {game.exe}</span></span>
                  <button type="button" className={g.remove} aria-label={`Убрать «${game.name}»`} title="Убрать"
                    onClick={() => removeCustomGame(game.exe)}>✕</button>
                </li>
              ))}
            </ul>
          )}
          <div className={s.rowBtns}>
            <button type="button" className={s.secondary} onClick={() => setAdding(true)}>Добавить игру</button>
          </div>
        </>
      )}
      {adding && <AddGameDialog onClose={() => setAdding(false)} />}
    </section>
  );
}

function AddGameDialog({ onClose }: { onClose: () => void }) {
  const [programs, setPrograms] = useState<{ exe: string; title: string }[] | null>(null);
  const [exe, setExe] = useState("");
  const [name, setName] = useState("");
  useEffect(() => {
    let active = true;
    void (desktop()?.listPrograms?.() ?? Promise.resolve([]))
      .then((list) => {
        if (active) setPrograms(list.filter((p) => !/^quazar(\.exe)?$/i.test(p.exe)).sort((a, b) => a.title.localeCompare(b.title, "ru")));
      })
      .catch(() => { if (active) setPrograms([]); });
    return () => { active = false; };
  }, []);
  const save = () => {
    addCustomGame({ exe, name });
    onClose();
  };
  return (
    <Dialog title="Добавить игру" onClose={onClose}>
      <p className={c.hint}>Запустите игру и выберите её среди открытых программ — Quazar будет узнавать её по этой программе.</p>
      {programs === null ? (
        <p className={c.hint}>Смотрим открытые программы…</p>
      ) : programs.length === 0 ? (
        <p className={c.hint}>Открытых программ не нашлось. Запустите игру и откройте это окно ещё раз.</p>
      ) : (
        <ul className={g.programs} aria-label="Открытые программы">
          {programs.map((p) => (
            <li key={p.exe}>
              <button type="button" className={`${g.program} ${p.exe === exe ? g.programOn : ""}`} aria-pressed={p.exe === exe}
                onClick={() => { setExe(p.exe); setName(p.title); }}>
                <span>{p.title}</span>
                <span className={g.exe}>{p.exe}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {exe && (
        <label className={c.label}>
          Как называть игру
          <input className={c.input} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
      )}
      <div className={c.dialogActions}>
        <button type="button" className={c.secondary} onClick={onClose}>Отмена</button>
        <button type="button" className={c.primary} disabled={!exe || !name.trim()} onClick={save}>Добавить</button>
      </div>
    </Dialog>
  );
}

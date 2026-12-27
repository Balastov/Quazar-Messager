import { useAuthStore } from "../../store/auth";
import { useUiStore } from "../../store/ui";
import { activityTracker, IDLE_MINUTES_OPTIONS, systemIdleSupported } from "../../presence/activity";
import StatusPicker from "../StatusPicker";
import CustomStatusEditor from "../status/CustomStatusEditor";
import { MyWorkSchedule } from "../constellation/WorkSettings";
import GamesSettings from "./GamesSettings";
import { useSettingsRun } from "./useSettingsRun";
import s from "../SettingsView.module.css";

/** Статус и присутствие: свой статус, «На встрече» и «Не беспокоить», «отошёл», во что играю, рабочее время. */
export default function StatusSection() {
  const user = useAuthStore((st) => st.user);
  const systemIdle = useUiStore((st) => st.systemIdle);
  const setSystemIdle = useUiStore((st) => st.setSystemIdle);
  const idleMinutes = useUiStore((st) => st.idleMinutes);
  const setIdleMinutes = useUiStore((st) => st.setIdleMinutes);
  const { setError, feedback } = useSettingsRun();
  if (!user) return null;

  return (
    <>
      <section className={s.card} aria-label="Статус">
        <h3 className={s.sectionTitle}>Свой статус</h3>
        <p className={s.hint}>
          Значок, текст и до какого времени — видят все, с кем у вас общий чат или Звезда. Только
          подпись: уведомления и звонки работают как обычно.
        </p>
        <CustomStatusEditor />
        <h3 className={s.sectionTitle} style={{ marginTop: 8 }}>На встрече или не беспокоить</h3>
        <StatusPicker />
        <p className={`${s.hint} ${s.desktopOnly}`}>
          Быстро поменять статус можно и кнопкой со своим именем внизу боковой панели.
        </p>
      </section>

      <section className={s.card}>
        <h3 className={s.sectionTitle}>Когда я «в сети» и «отошёл»</h3>
        <ul className={s.legend}>
          <li>
            <span className={`${s.legendDot} ${s.legendOnline}`} aria-hidden />
            <span><b>В сети</b> — вы работаете с Quazar или вы в звонке, на Планете, в Комнате.</span>
          </li>
          <li>
            <span className={`${s.legendDot} ${s.legendAway}`} aria-hidden />
            <span>
              <b>Отошёл(ла)</b> — на компьютере долго не трогали мышь и клавиатуру, на телефоне приложение
              свёрнуто или экран погас.
            </span>
          </li>
          <li>
            <span className={`${s.legendDot} ${s.legendBusy}`} aria-hidden />
            <span><b>На встрече</b> или <b>не беспокоить</b> — вы поставили сами.</span>
          </li>
        </ul>
        <p className={s.hint}>В остальное время собеседники видят «был(а) …».</p>
        <label className={s.selectRow}>
          <span className={s.toggleLabel}>Считать, что я отошёл, через</span>
          <select className={s.select} value={idleMinutes} onChange={(e) => setIdleMinutes(Number(e.target.value))}>
            {IDLE_MINUTES_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {m} мин
              </option>
            ))}
          </select>
        </label>
        <p className={s.hint}>
          Без мыши и клавиатуры на этом устройстве. Больше — если часто сидите на встречах в
          Zoom или Телемосте и не хотите выглядеть «отошедшим».
        </p>
        {systemIdleSupported() && (
          <>
            <label className={s.toggle}>
              <input
                type="checkbox"
                checked={systemIdle}
                onChange={(e) => {
                  const on = e.target.checked;
                  if (!on) {
                    setSystemIdle(false);
                    activityTracker?.stopSystemIdle();
                    return;
                  }
                  void activityTracker?.startSystemIdle(true).then((ok) => {
                    setSystemIdle(ok);
                    if (!ok) setError("Браузер не дал доступ к определению простоя");
                  });
                }}
              />
              <span className={s.toggleUi} />
              <span className={s.toggleLabel}>Точнее определять, что я отошёл</span>
            </label>
            <p className={s.hint}>
              Браузер сообщит, когда вы {idleMinutes} мин не пользуетесь компьютером вообще (в
              любых программах) или заблокировали экран. Пока вы работаете в другом окне, вы
              будете «в сети».
            </p>
          </>
        )}
      </section>

      <GamesSettings />

      <section className={s.card}>
        <h3 className={s.sectionTitle}>Рабочее время</h3>
        <p className={s.hint}>
          Для рабочих Звёзд, где владелец включил рабочее время. Коллеги увидят, что у вас
          нерабочее время, а стуки и приглашения вне ваших часов придут без звука и уведомлений.
        </p>
        <MyWorkSchedule />
      </section>
      {feedback}
    </>
  );
}

import { useCallback, useEffect, useId, useState } from "react";
import { starsApi, type StarAsset, type StarDetail } from "../../api/stars";
import { useStarsStore } from "../../store/stars";
import { useVoiceStore } from "../../store/voice";
import { actionKey, comboLabel, comboOf, DEFAULT_DEAFEN_KEY, DEFAULT_MIC_KEY, keyLabel, typesText } from "../../voice/keys";
import { desktop } from "../../platform/desktop";
import { overlaySupported, useOverlayPrefs, type OverlayCorner } from "../../platform/overlay";
import CollapsibleSection from "../CollapsibleSection";
import settings from "../SettingsView.module.css";
import { apiError } from "./rules";
import s from "./Constellation.module.css";
import g from "./Gaming.module.css";

const NO_ASSETS: StarAsset[] = [];

/** Звуковая панель: встроенные звуки и звуки Звезды. Слышат все на этой Планете. */
export function Soundboard({ detail, channelId }: { detail: StarDetail; channelId: string }) {
  const assets = useStarsStore((st) => st.assets[detail.id] ?? NO_ASSETS);
  const loadAssets = useStarsStore((st) => st.loadAssets);
  const boardSounds = useStarsStore((st) => st.boardSounds);
  const loadBoardSounds = useStarsStore((st) => st.loadBoardSounds);
  const [error, setError] = useState<string | null>(null);
  const sounds = assets.filter((a) => a.kind === "sound");

  useEffect(() => {
    void loadAssets(detail.id).catch(() => {});
  }, [detail.id, loadAssets]);
  // Общий набор правят в «Чёрной дыре» — берём свежий при каждом открытии панели.
  useEffect(() => {
    void loadBoardSounds(detail.id).catch(() => {});
  }, [detail.id, loadBoardSounds]);

  const play = (sound: string) => {
    setError(null);
    void starsApi.playSound(detail.id, channelId, sound).catch((err) => setError(apiError(err)));
  };

  return (
    <div className={g.soundboard}>
      <div className={g.soundGrid}>
        {(boardSounds ?? []).map((b) => (
          <button key={b.id} type="button" className={g.soundButton} title={b.description || undefined}
            onClick={() => play(`builtin:${b.id}`)}>
            <span className={g.soundEmoji}>{b.emoji}</span>
            {b.name}
          </button>
        ))}
        {sounds.map((a) => (
          <button key={a.id} type="button" className={g.soundButton} onClick={() => play(a.id)}>
            <span className={g.soundEmoji}>{a.emoji ?? "🔊"}</span>
            {a.name}
          </button>
        ))}
      </div>
      <p className={s.hint}>Звук услышат все на Планете — у себя, не через микрофон. Не чаще раза в 2,5 секунды.</p>
      {error && <div className={s.error}>{error}</div>}
    </div>
  );
}

/** Рация и горячие клавиши — в окне «Микрофон и динамик» в комнате. */
export function VoiceKeysSettings() {
  const keys = useVoiceStore((st) => st.keys);
  const desktopApp = overlaySupported(desktop());
  const overlay = useOverlayPrefs();
  const keysSummary = [
    keys.ptt ? `рация: ${keyLabel(keys.pttKey)}` : `микрофон: ${comboLabel(actionKey(keys, "mic"))}`,
    `звук: ${comboLabel(actionKey(keys, "deafen"))}`,
    desktopApp && overlay.globalKeys ? "и в других программах" : "",
  ].filter(Boolean).join(" · ");
  const overlaySummary = !overlay.enabled
    ? "выключен"
    : `включён · ${overlay.corner === "custom" ? "своё место" : CORNERS.find((c) => c.value === overlay.corner)?.label.toLowerCase() ?? ""}`;

  return (
    <div>
      <CollapsibleSection id="voice-keys" title="Горячие клавиши" summary={keysSummary}>
        <HotkeysSettings />
      </CollapsibleSection>
      {desktopApp && (
        <CollapsibleSection id="overlay" title="Оверлей" summary={overlaySummary}>
          <OverlaySettings />
        </CollapsibleSection>
      )}
    </div>
  );
}

/** Переключатель вместо галочки — как «Порог микрофона». */
function Switch({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <label className={settings.toggle}>
      {children}
      <span className={settings.toggleUi} />
      <span className={settings.toggleLabel}>{label}</span>
    </label>
  );
}

/**
 * Ждём нажатия, пока capturing: Esc — отмена, остальное — в onKey. Ловим раньше всех (capture),
 * чтобы нажатое сочетание не выключило микрофон прямо во время назначения.
 */
function useKeyCapture(capturing: boolean, onKey: (e: KeyboardEvent) => boolean | void, onCancel: () => void) {
  useEffect(() => {
    if (!capturing) return;
    const handle = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code === "Escape") onCancel();
      else onKey(e);
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [capturing, onKey, onCancel]);
}

/** «Микрофон  [Ctrl+Shift+M] ✕»: нажать — и нажать новое сочетание, как в Discord. */
function KeyField({ label, value, disabled, onChange }: {
  label: string;
  value: string | null;
  disabled?: boolean;
  onChange: (value: string | null) => void;
}) {
  const [capturing, setCapturing] = useState(false);
  const stop = useCallback(() => setCapturing(false), []);
  const take = useCallback((e: KeyboardEvent) => {
    const combo = comboOf(e);
    if (!combo) return; // пока только Ctrl/Shift/Alt — ждём основную клавишу
    // Пробел на кнопке в фокусе нажал бы её снова при отпускании.
    (e.target as HTMLElement | null)?.blur?.();
    setCapturing(false);
    onChange(combo);
  }, [onChange]);
  useKeyCapture(capturing, take, stop);
  return (
    <div className={s.row}>
      <span className={s.hint} style={{ minWidth: 150 }}>{label}</span>
      <button
        type="button"
        className={`${capturing ? s.primary : s.secondary} ${s.small}`}
        disabled={disabled}
        onClick={() => setCapturing((on) => !on)}
        onBlur={stop}
      >
        {capturing ? "Нажмите сочетание… (Esc — отмена)" : comboLabel(value)}
      </button>
      {value && !capturing && !disabled && (
        <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => onChange(null)} aria-label={`${label}: убрать клавишу`}
          title="Убрать клавишу">
          ✕
        </button>
      )}
    </div>
  );
}

/** «2.24.0» ≥ «2.23.1». */
function versionAtLeast(version: string | undefined, min: string): boolean {
  const a = (version ?? "").split(".").map((n) => parseInt(n, 10) || 0);
  const b = min.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < b.length; i++) if ((a[i] ?? 0) !== b[i]) return (a[i] ?? 0) > b[i];
  return true;
}

/** С этой версии приложение для компьютера ловит в других программах назначенные клавиши, а не только Ctrl+Shift+M/D. */
const CUSTOM_GLOBAL_KEYS = "2.24.0";

/** Клавиши микрофона и звука собеседников, рация; в приложении для компьютера — и в других программах. */
export function HotkeysSettings() {
  const keys = useVoiceStore((st) => st.keys);
  const setVoiceKeys = useVoiceStore((st) => st.setVoiceKeys);
  const [capturingPtt, setCapturingPtt] = useState(false);
  const stopPtt = useCallback(() => setCapturingPtt(false), []);
  const takePtt = useCallback((e: KeyboardEvent) => {
    (e.target as HTMLElement | null)?.blur?.();
    setCapturingPtt(false);
    void setVoiceKeys({ ...keys, pttKey: e.code });
  }, [keys, setVoiceKeys]);
  useKeyCapture(capturingPtt, takePtt, stopPtt);

  const bridge = desktop();
  const desktopApp = overlaySupported(bridge);
  const mic = actionKey(keys, "mic");
  const deafen = actionKey(keys, "deafen");
  // Одно сочетание — одно действие: назначили то же, что у другого, — у другого снимаем.
  const assign = (action: "mic" | "deafen", value: string | null) => {
    const other = action === "mic" ? deafen : mic;
    const next = { ...keys, micKey: mic, deafenKey: deafen, [action === "mic" ? "micKey" : "deafenKey"]: value };
    if (value && other === value) next[action === "mic" ? "deafenKey" : "micKey"] = null;
    void setVoiceKeys(next);
  };
  const typing = [mic && !keys.ptt ? mic : null, deafen].filter((k): k is string => !!k && typesText(k));
  const custom = mic !== DEFAULT_MIC_KEY || deafen !== DEFAULT_DEAFEN_KEY;

  return (
    <>
      <KeyField label="Микрофон вкл/выкл" value={mic} disabled={keys.ptt} onChange={(v) => assign("mic", v)} />
      <KeyField label="Звук собеседников" value={deafen} onChange={(v) => assign("deafen", v)} />
      {keys.ptt && <p className={s.hint}>С рацией микрофон включается клавишей рации.</p>}
      {typing.length > 0 && (
        <p className={`${s.hint} ${s.warn}`} role="status">
          {typing.map((k) => comboLabel(k)).join(" и ")} без Ctrl или Alt{" "}
          {typing.length > 1 ? "не сработают" : "не сработает"}, пока вы печатаете
          {desktopApp ? ", и в других программах — иначе там эту клавишу было бы не нажать" : ""}. Удобнее
          F1–F12 или сочетание с Ctrl или Alt.
        </p>
      )}
      <Switch label="Рация: говорить, только пока держу клавишу">
        <input type="checkbox" checked={keys.ptt} onChange={(e) => void setVoiceKeys({ ...keys, ptt: e.target.checked })} />
      </Switch>
      {keys.ptt && (
        <div className={s.row}>
          <span className={s.hint}>Клавиша:</span>
          <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => setCapturingPtt(true)} onBlur={stopPtt}>
            {capturingPtt ? "Нажмите клавишу… (Esc — отмена)" : keyLabel(keys.pttKey)}
          </button>
        </div>
      )}
      {desktopApp ? (
        <GlobalKeysSettings oldApp={custom && !versionAtLeast(bridge?.version, CUSTOM_GLOBAL_KEYS)} />
      ) : (
        <p className={s.hint}>Клавиши работают, пока открыта вкладка Quazar.</p>
      )}
    </>
  );
}

const CORNERS: { value: OverlayCorner; label: string }[] = [
  { value: "top-left", label: "Слева сверху" },
  { value: "top-right", label: "Справа сверху" },
  { value: "bottom-left", label: "Слева снизу" },
  { value: "bottom-right", label: "Справа снизу" },
];

const SIZES: { value: number; label: string }[] = [
  { value: 0.75, label: "Маленький" },
  { value: 1, label: "Обычный" },
  { value: 1.25, label: "Крупный" },
  { value: 1.5, label: "Очень крупный" },
];

type Display = { id: number; name: string; primary: boolean };

/** Мониторы от десктопа; перечитываем, когда окно Quazar снова в фокусе (могли подключить второй). */
function useDisplays(): Display[] {
  const [displays, setDisplays] = useState<Display[]>([]);
  useEffect(() => {
    const bridge = desktop();
    if (!bridge?.listDisplays) return;
    let alive = true;
    const load = () => void bridge.listDisplays!().then((next) => { if (alive && Array.isArray(next)) setDisplays(next); }, () => {});
    load();
    window.addEventListener("focus", load);
    return () => { alive = false; window.removeEventListener("focus", load); };
  }, []);
  return displays;
}

/** Десктоп: клавиши микрофона и звука — и в других программах. */
function GlobalKeysSettings({ oldApp }: { oldApp: boolean }) {
  const { globalKeys, keysTaken, setPrefs } = useOverlayPrefs();
  const keys = useVoiceStore((st) => st.keys);
  const taken = keysTaken.map((k) => (k === "mic" || k === "deafen" ? comboLabel(actionKey(keys, k)) : "")).filter(Boolean);
  return (
    <>
      <Switch label="Клавиши работают и в других программах">
        <input type="checkbox" checked={globalKeys} onChange={(e) => setPrefs({ globalKeys: e.target.checked })} />
      </Switch>
      {globalKeys && oldApp && (
        <p className={`${s.hint} ${s.warn}`} role="status">
          В других программах эта версия приложения пока ловит только Ctrl+Shift+M и Ctrl+Shift+D — ваши клавиши
          заработают там после обновления приложения. В окне Quazar они работают уже сейчас.
        </p>
      )}
      {globalKeys && taken.length > 0 && (
        <p className={`${s.hint} ${s.warn}`} role="status">
          {taken.join(" и ")} {taken.length > 1 ? "заняты" : "занята"} другой программой: в других программах{" "}
          {taken.length > 1 ? "они не сработают" : "она не сработает"}. В окне Quazar — работает. Назначьте другое сочетание
          или смените его в той программе — Quazar попробует снова, когда вы в следующий раз переключитесь на другое окно.
        </p>
      )}
    </>
  );
}

/** Десктоп: оверлей поверх окон — кто в комнате и кто говорит. */
export function OverlaySettings() {
  const { enabled, corner, onlySpeaking, scale, opacity, display, alerts, placing, setPrefs } = useOverlayPrefs();
  const bridge = desktop();
  const displays = useDisplays();
  const opacityId = useId();
  // Выбранный монитор отключили — оверлей на основном, так и показываем.
  const shownDisplay = displays.some((d) => d.id === display) ? String(display) : "";
  return (
    <>
      <Switch label="Показывать оверлей поверх окон: кто в комнате и кто говорит">
        <input type="checkbox" checked={enabled} onChange={(e) => setPrefs({ enabled: e.target.checked })} />
      </Switch>
      {enabled && (
        <>
          <Switch label="Только те, кто говорит">
            <input type="checkbox" checked={onlySpeaking} onChange={(e) => setPrefs({ onlySpeaking: e.target.checked })} />
          </Switch>
          {bridge?.onOverlayAction && (
            <Switch label="Звонки, стук, приглашения, «Скоро встреча» и новые сообщения — в оверлее, с кнопками">
              <input type="checkbox" checked={alerts} onChange={(e) => setPrefs({ alerts: e.target.checked })} />
            </Switch>
          )}
          {bridge?.onOverlayAction && alerts && (
            <p className={s.hint}>
              Сообщения чатов и Звёзд видны в оверлее, пока вы в комнате или звонке, — поверх игры в оконном режиме
              или в режиме «без рамки». В полноэкранном режиме игры оверлей не виден.
            </p>
          )}
          {onlySpeaking && (
            <p className={s.hint}>Строка гаснет через 2 секунды после того, как человек замолчал. Вас видно и тогда, когда у вас выключен микрофон или звук.</p>
          )}
          <div className={s.row}>
            <span className={s.hint}>Где:</span>
            <select className={s.select} value={corner} aria-label="Где показывать оверлей"
              onChange={(e) => setPrefs({ corner: e.target.value as OverlayCorner, position: null })}>
              {CORNERS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              {corner === "custom" && <option value="custom">Своё место</option>}
            </select>
            {displays.length > 1 && (
              <select className={s.select} value={shownDisplay} aria-label="На каком мониторе"
                onChange={(e) => setPrefs({ display: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Основной монитор</option>
                {displays.filter((d) => !d.primary).map((d) => <option key={d.id} value={String(d.id)}>{d.name}</option>)}
              </select>
            )}
            {bridge?.placeOverlay && (
              <button type="button" className={`${s.secondary} ${s.small}`} aria-pressed={placing}
                onClick={() => bridge.placeOverlay!(!placing)}>
                {placing ? "Готово" : "Переместить"}
              </button>
            )}
          </div>
          {placing && (
            <p className={s.hint} role="status">Перетащите оверлей мышью куда удобно — хоть на другой монитор — и нажмите «Готово».</p>
          )}
          <div className={s.row}>
            <span className={s.hint}>Размер:</span>
            <select className={s.select} value={String(scale)} aria-label="Размер оверлея"
              onChange={(e) => setPrefs({ scale: Number(e.target.value) })}>
              {SIZES.map((size) => <option key={size.value} value={String(size.value)}>{size.label}</option>)}
            </select>
          </div>
          <div className={settings.sliderHead}>
            <label htmlFor={opacityId} className={settings.toggleLabel}>Прозрачность</label>
          </div>
          <input id={opacityId} type="range" min={20} max={100} step={1} value={opacity} className={settings.slider}
            aria-label="Прозрачность фона оверлея" aria-valuetext={`плотность ${opacity}%`}
            style={{ "--fill": `${((opacity - 20) / 80) * 100}%` } as React.CSSProperties}
            onChange={(e) => setPrefs({ opacity: Number(e.target.value) })} />
          {/* Хранится плотность фона: вправо — плотнее. Процента рядом нет: с названием «Прозрачность» он читался бы наоборот. */}
          <div className={settings.sliderScale} aria-hidden="true">
            <span>Прозрачно</span>
            <span>Плотно</span>
          </div>
        </>
      )}
      <p className={s.hint}>
        Оверлей появляется, когда окно Quazar не впереди; его видно поверх программ и игр в оконном режиме,
        но не в полноэкранном режиме игр. В показ экрана он не попадает.
      </p>
    </>
  );
}

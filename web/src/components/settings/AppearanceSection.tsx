import { useEffect, useRef, useState } from "react";
import { usersApi } from "../../api/users";
import { useAuthStore } from "../../store/auth";
import { devicePrefsOf, setDeviceThemePrefs, useDeviceThemeStore } from "../../store/themeDevice";
import type { User } from "../../api/types";
import {
  activeBranch,
  BRANCHES,
  isPremiumTheme,
  themeInfo,
  prefsOf,
  systemBranch,
  themesOf,
  watchSystemBranch,
  type ThemeBranch,
  type ThemeInfo,
  type ThemeMode,
  type ThemePrefs,
} from "../../styles/themes";
import { useUiStore } from "../../store/ui";
import { FEED_MAX, useLayoutStore } from "../../store/layout";
import { useWallpaperStore } from "../../store/wallpaper";
import { usePhoneLayout } from "../../navigation/usePhoneLayout";
import { DEFAULT_GLASS_TRANSPARENCY } from "../../styles/glass";
import { defaultTextSize, TEXT_SIZE_MAX, TEXT_SIZE_MIN } from "../../styles/textSize";
import { prepareBackground } from "../../utils/wallpaper";
import { useSettingsRun } from "./useSettingsRun";
import { setThemePreview } from "../../styles/themeSync";
import { premiumApi } from "../../api/premium";
import PremiumBadge from "../premium/PremiumBadge";
import PremiumLockDialog from "../premium/PremiumLockDialog";
import PremiumPill from "../premium/PremiumPill";
import { startPremiumTrial, usePremiumActive } from "../premium/trial";
import p from "../premium/Premium.module.css";
import m from "../MessageView.module.css";
import s from "../SettingsView.module.css";

export default function AppearanceSection() {
  const glassTransparency = useUiStore((st) => st.glassTransparency);
  const wideFeed = useLayoutStore((st) => st.wideFeed);
  const phoneLayout = usePhoneLayout();
  const setGlassTransparency = useUiStore((st) => st.setGlassTransparency);
  const personalWallpaper = useWallpaperStore((st) => st.personalUrl);
  const setPersonalWallpaper = useWallpaperStore((st) => st.setPersonal);
  const wallpaperRef = useRef<HTMLInputElement>(null);
  const { busy, run, setStatus, feedback } = useSettingsRun();
  const textSizeChoice = useUiStore((st) => st.textSize);
  const setTextSize = useUiStore((st) => st.setTextSize);
  const standardSize = defaultTextSize(usePhoneLayout());
  const textSize = textSizeChoice ?? standardSize;
  const textFill = ((textSize - TEXT_SIZE_MIN) / (TEXT_SIZE_MAX - TEXT_SIZE_MIN)) * 100;
  const user = useAuthStore((st) => st.user);
  const device = useDeviceThemeStore();
  const prefs: ThemePrefs = user?.theme
    ? (devicePrefsOf(device, user.id) ?? prefsOf(user))
    : { mode: "system", light: null, dark: null };
  const system = useSystemBranch();
  const active = activeBranch(prefs.mode, system);
  const premium = usePremiumActive();
  // Примерка темы Quazar Premium: показываем, пока открыты настройки, не сохраняя.
  const [trying, setTrying] = useState<ThemeInfo | null>(null);
  const [trialAvailable, setTrialAvailable] = useState(false);
  const [locked, setLocked] = useState(false);
  useEffect(() => () => setThemePreview(null), []);
  useEffect(() => {
    if (premium) {
      setTrying(null);
      setThemePreview(null);
      return;
    }
    premiumApi.get().then((info) => setTrialAvailable(info.trial_available)).catch(() => {});
  }, [premium]);
  const shownNow = themeInfo(prefs[active] ?? (active === "light" ? "pulsar" : "quazar"));

  /**
   * Тема своя на каждом устройстве: включаем и запоминаем здесь сразу. В аккаунт тоже отправляем —
   * с последнего выбора начнёт новое устройство; не сохранилось там — на этом устройстве всё равно стоит.
   */
  const save = (patch: Pick<User, "theme" | "theme_mode" | "theme_light" | "theme_dark">) => {
    const me = useAuthStore.getState().user;
    if (!me) return;
    const local: Partial<ThemePrefs> = {};
    if (patch.theme_mode) local.mode = patch.theme_mode;
    if (patch.theme_light) local.light = patch.theme_light;
    if (patch.theme_dark) local.dark = patch.theme_dark;
    setDeviceThemePrefs(me.id, { ...prefs, ...local });
    usersApi
      .updateMe(patch)
      .then(() => {
        const now = useAuthStore.getState().user;
        if (now) useAuthStore.getState().setUser({ ...now, ...patch });
      })
      .catch(() => {});
  };

  const pickMode = (mode: ThemeMode) => {
    if (mode === prefs.mode) return;
    // Тема ветки, если её уже выбирали, — сразу и в theme (её читают клиенты без веток).
    const shown = prefs[activeBranch(mode, system)];
    save(shown ? { theme_mode: mode, theme: shown } : { theme_mode: mode });
  };

  /** Тема другой ветки при постоянном режиме — переключаемся и на ветку: человек хочет её видеть. */
  const pickTheme = (t: ThemeInfo, force = false) => {
    if (isPremiumTheme(t.id) && !premium && !force) {
      setTrying(t);
      setThemePreview(t.id);
      return;
    }
    setTrying(null);
    setThemePreview(null);
    const mode = prefs.mode === "system" ? "system" : t.branch;
    if (t.id === prefs[t.branch] && mode === prefs.mode) return;
    const patch: Parameters<typeof save>[0] = { [t.branch === "light" ? "theme_light" : "theme_dark"]: t.id };
    if (mode !== prefs.mode) patch.theme_mode = mode;
    if (activeBranch(mode, system) === t.branch) patch.theme = t.id;
    save(patch);
  };

  return (
    <>
      {trying && (
        <div className={p.tryOn} role="status">
          <div className={p.tryOnHead}>
            <PremiumBadge size={24} />
            <div>
              <b>Примерка: тема «{trying.name}»</b>
              <br />
              <span>Это тема Quazar Premium. Когда закроете настройки, вернётся «{shownNow.name}».</span>
            </div>
          </div>
          <div className={p.tryOnButtons}>
            {trialAvailable ? (
              <button
                type="button"
                className={p.lockPrimary}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await startPremiumTrial();
                    pickTheme(trying, true);
                    setStatus("Пробный Quazar Premium подключён");
                  })
                }
              >
                Оставить — 1 месяц бесплатно
              </button>
            ) : (
              <button type="button" className={p.lockPrimary} onClick={() => setLocked(true)}>
                Оставить — с Premium
              </button>
            )}
            <button
              type="button"
              className={p.lockSecondary}
              onClick={() => {
                setTrying(null);
                setThemePreview(null);
              }}
            >
              Вернуть «{shownNow.name}»
            </button>
          </div>
        </div>
      )}
      {locked && trying && (
        <PremiumLockDialog
          title={`Тема «${trying.name}» — с Premium`}
          text="С Quazar Premium доступны все 10 тем оформления, в светлой и тёмной ветке."
          onClose={() => setLocked(false)}
          onUpgraded={() => {
            setLocked(false);
            pickTheme(trying, true);
          }}
        />
      )}
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Тема</h3>
        <div className={s.modeRow} role="radiogroup" aria-label="Оформление">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={m.id === prefs.mode}
              className={m.id === prefs.mode ? `${s.modeOption} ${s.modeOptionActive}` : s.modeOption}
              onClick={() => pickMode(m.id)}
            >
              {m.name}
            </button>
          ))}
        </div>
        <p className={s.hint}>
          {prefs.mode === "system"
            ? `Сейчас в системе ${system === "light" ? "светлое" : "тёмное"} оформление. В каждой ветке включается тема, которую вы выбрали в ней последней.`
            : "В каждой ветке включается тема, которую вы выбрали в ней последней."}
          {!premium && " Темы со значком Premium можно примерить — нажмите на любую."}
        </p>
        {BRANCHES.map((b) => (
          <div key={b.id} className={s.themeBranch}>
            <div className={s.themeBranchHead}>
              <span className={s.themeBranchName}>{b.label}</span>
              {b.id === active && <span className={s.themeBranchNow}>сейчас</span>}
            </div>
            <div className={s.themeGrid} role="radiogroup" aria-label={b.label}>
              {themesOf(b.id).map((t) => {
                const checked = trying ? t.id === trying.id : t.id === prefs[b.id];
                const lockedTheme = !premium && isPremiumTheme(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    className={checked ? `${s.themeOption} ${s.themeOptionActive}` : s.themeOption}
                    onClick={() => pickTheme(t)}
                  >
                    <span className={s.themePreview} style={{ background: t.preview.background, position: "relative" }} aria-hidden>
                      {lockedTheme && <PremiumPill className={p.pillCorner} />}
                      <span className={s.themeBubbleIn} style={{ background: t.preview.incoming, color: t.preview.text }}>
                        Привет!
                      </span>
                      <span className={s.themeBubbleOut} style={{ background: t.preview.outgoing, color: t.preview.ownText }}>
                        Привет 👋
                      </span>
                    </span>
                    <span className={s.themeName}>{t.name}</span>
                    <span className={s.themeHint}>{t.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        <p className={s.hint}>
          Запоминается на этом устройстве: на компьютере и телефоне может быть разной. Новое устройство начнёт с
          последней выбранной.
        </p>
      </section>

      <section className={s.card}>
        <div className={s.sliderHead}>
          <label htmlFor="text-size" className={s.sectionTitle}>
            Размер текста
          </label>
          <span className={s.sliderValue}>{textSize}</span>
        </div>
        {/* Пример переписки — весь интерфейс меняется вместе с ползунком. */}
        <div className={s.textPreview} aria-hidden>
          <div className={m.otherBubble}>
            <div className={m.text}>Привет! Так нормально читается?</div>
            <span className={m.meta}>12:30</span>
          </div>
          <div className={m.ownBubble}>
            <div className={m.text}>Да, теперь в самый раз 👍</div>
            <span className={m.meta}>12:31</span>
          </div>
        </div>
        <input
          id="text-size"
          type="range"
          min={TEXT_SIZE_MIN}
          max={TEXT_SIZE_MAX}
          step={1}
          value={textSize}
          onChange={(e) => setTextSize(Number(e.target.value))}
          className={s.slider}
          style={{ "--fill": `${textFill}%` } as React.CSSProperties}
          aria-valuetext={`${textSize} пикселей`}
        />
        <div className={`${s.sliderScale} ${s.textSizeScale}`}>
          <span className={s.textSizeSmall}>А</span>
          <span className={s.textSizeLarge}>А</span>
        </div>
        <p className={s.hint}>Только на этом устройстве: на телефоне и компьютере удобный размер разный.</p>
        {textSizeChoice !== null && textSizeChoice !== standardSize && (
          <div className={s.rowBtns}>
            <button type="button" className={s.secondary} onClick={() => setTextSize(null)}>
              По умолчанию ({standardSize})
            </button>
          </div>
        )}
      </section>

      {!phoneLayout && (
        <section className={s.card}>
          <label className={s.toggle}>
            <input type="checkbox" checked={wideFeed} onChange={(e) => useLayoutStore.getState().setWideFeed(e.target.checked)} />
            <span className={s.toggleUi} />
            <span className={s.toggleLabel}>Широкая лента сообщений</span>
          </label>
          <p className={s.hint}>
            Выключено — переписка не шире {FEED_MAX} px и стоит по центру, глазам не приходится бегать от края до края.
            Включено — сообщения во всю ширину окна. Только на этом устройстве.
          </p>
        </section>
      )}

      <section className={s.card}>
        <div className={s.sliderHead}>
          <label htmlFor="glass-transparency" className={s.sectionTitle}>
            Прозрачность
          </label>
          <span className={s.sliderValue}>{glassTransparency}%</span>
        </div>
        <input
          id="glass-transparency"
          type="range"
          min={0}
          max={100}
          step={1}
          value={glassTransparency}
          onChange={(e) => setGlassTransparency(Number(e.target.value))}
          className={s.slider}
          style={{ "--fill": `${glassTransparency}%` } as React.CSSProperties}
        />
        <div className={s.sliderScale}>
          <span>Матовое стекло</span>
          <span>Прозрачное</span>
        </div>
        {glassTransparency !== DEFAULT_GLASS_TRANSPARENCY && (
          <div className={s.rowBtns}>
            <button type="button" className={s.secondary} onClick={() => setGlassTransparency(DEFAULT_GLASS_TRANSPARENCY)}>
              По умолчанию
            </button>
          </div>
        )}
      </section>

      <section className={s.card}>
        <div className={s.wallpaperRow}>
          <div
            className={s.wallpaperPreview}
            style={{ backgroundImage: `url(${JSON.stringify(personalWallpaper ?? "/bg-desktop-soft.jpg")})` }}
            aria-hidden
          />
          <div className={s.meta}>
            <h3 className={s.sectionTitle}>Фон приложения</h3>
            <p className={s.hint}>
              Видите только вы — на всех своих устройствах. В чате с общим фоном и в Звезде со
              своим фоном показывается их фон.
            </p>
          </div>
        </div>
        <div className={s.rowBtns}>
          <button type="button" className={s.secondary} disabled={busy} onClick={() => wallpaperRef.current?.click()}>
            Выбрать картинку
          </button>
          {personalWallpaper && (
            <button
              type="button"
              className={s.secondary}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await setPersonalWallpaper(null);
                  setStatus("Вернули стандартный фон");
                })
              }
            >
              Стандартный
            </button>
          )}
        </div>
        <input
          ref={wallpaperRef}
          aria-label="Картинка для фона приложения"
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          className={s.hidden}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void run(async () => {
              await setPersonalWallpaper(await prepareBackground(file));
              setStatus("Фон приложения обновлён");
            });
          }}
        />
      </section>
      {feedback}
    </>
  );
}

const MODES: { id: ThemeMode; name: string }[] = [
  ...BRANCHES.map((b) => ({ id: b.id, name: b.name })),
  { id: "system", name: "Как в системе" },
];

/** Оформление системы сейчас — с подпиской на смену (день/ночь). */
function useSystemBranch(): ThemeBranch {
  const [branch, setBranch] = useState<ThemeBranch>(() => systemBranch());
  useEffect(() => watchSystemBranch(setBranch), []);
  return branch;
}

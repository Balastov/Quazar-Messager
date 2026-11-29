import { useRef } from "react";
import { usersApi } from "../../api/users";
import { useAuthStore } from "../../store/auth";
import { parseTheme, THEMES, type ThemeId } from "../../styles/themes";
import { useUiStore } from "../../store/ui";
import { useWallpaperStore } from "../../store/wallpaper";
import { usePhoneLayout } from "../../navigation/usePhoneLayout";
import { DEFAULT_GLASS_TRANSPARENCY } from "../../styles/glass";
import { defaultTextSize, TEXT_SIZE_MAX, TEXT_SIZE_MIN } from "../../styles/textSize";
import { prepareBackground } from "../../utils/wallpaper";
import { useSettingsRun } from "./useSettingsRun";
import m from "../MessageView.module.css";
import s from "../SettingsView.module.css";

export default function AppearanceSection() {
  const glassTransparency = useUiStore((st) => st.glassTransparency);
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
  const theme = parseTheme(useAuthStore((st) => st.user?.theme));

  /** Тема одна на аккаунт: включаем сразу, сохраняем на сервере; не вышло — возвращаем прежнюю. */
  const pickTheme = (id: ThemeId) => {
    const auth = useAuthStore.getState();
    if (!auth.user || id === theme) return;
    const previous = auth.user.theme;
    auth.setUser({ ...auth.user, theme: id });
    void run(async () => {
      try {
        await usersApi.updateMe({ theme: id });
      } catch (err) {
        const user = useAuthStore.getState().user;
        if (user) useAuthStore.getState().setUser({ ...user, theme: previous });
        throw err;
      }
    });
  };

  return (
    <>
      <section className={s.card}>
        <div className={s.toggleLabel}>Тема</div>
        <div className={s.themeGrid} role="radiogroup" aria-label="Тема">
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={t.id === theme}
              className={t.id === theme ? `${s.themeOption} ${s.themeOptionActive}` : s.themeOption}
              onClick={() => pickTheme(t.id)}
            >
              <span className={s.themePreview} style={{ background: t.preview.background }} aria-hidden>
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
          ))}
        </div>
        <p className={s.hint}>Одна на все ваши устройства.</p>
      </section>

      <section className={s.card}>
        <div className={s.sliderHead}>
          <label htmlFor="text-size" className={s.toggleLabel}>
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

      <section className={s.card}>
        <div className={s.sliderHead}>
          <label htmlFor="glass-transparency" className={s.toggleLabel}>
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
            style={{ backgroundImage: `url(${JSON.stringify(personalWallpaper ?? "/bg-desktop.jpg")})` }}
            aria-hidden
          />
          <div className={s.meta}>
            <div className={s.toggleLabel}>Фон приложения</div>
            <p className={s.hint}>
              Видите только вы — на всех своих устройствах. В чате с общим фоном и в Звезде со
              своим фоном показывается их фон.
            </p>
          </div>
        </div>
        <div className={s.rowBtns}>
          <button type="button" className={s.primary} disabled={busy} onClick={() => wallpaperRef.current?.click()}>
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

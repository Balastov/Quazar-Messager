import { useEffect, useState } from "react";
import {
  browserPermission,
  getNotifyPrefs,
  setNotifyPrefs,
  subscribeNotifyPrefs,
  type NotifyPrefs,
} from "../../notifications/prefs";
import { playSoftChime } from "../../notifications/sound";
import { requestNotifyPermission } from "../../notifications/notify";
import { ensurePushSubscription } from "../../notifications/push";
import { useUiStore } from "../../store/ui";
import { useSettingsRun } from "./useSettingsRun";
import { ANDROID_NOTIFY_HINT, inAndroidApp } from "../../platform/android";
import { inIosApp, IOS_NOTIFY_HINT } from "../../platform/ios";
import { androidPushPermission, androidPushPlugin, syncAndroidPush, type AndroidPushPermission } from "../../platform/androidPush";
import s from "../SettingsView.module.css";

export default function NotificationsSection() {
  const [prefs, setPrefs] = useState<NotifyPrefs>(() => getNotifyPrefs());
  const [permission, setPermission] = useState(browserPermission);
  // Приложение для Android с уведомлениями (2.5.0+): разрешение даёт Android, а не браузер.
  const appPush = !!androidPushPlugin();
  const [appPermission, setAppPermission] = useState<AndroidPushPermission | null>(null);
  const { setStatus, setError, feedback } = useSettingsRun();

  useEffect(() => subscribeNotifyPrefs(setPrefs), []);
  useEffect(() => {
    const sync = () => {
      setPermission(browserPermission());
      if (appPush) void androidPushPermission().then(setAppPermission);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [appPush]);

  const permissionLabel =
    permission === "unsupported"
      ? "Браузер не поддерживает уведомления"
      : permission === "granted"
        ? "Разрешены браузером"
        : permission === "denied"
          ? "Заблокированы в браузере"
          : "Ещё не запрашивались";

  return (
    <>
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Сообщения</h3>
        {appPush ? (
          <p className={s.hint} data-android-push>
            В приложении:{" "}
            <span className={s.perm}>
              {appPermission === "granted" ? "Разрешены" : appPermission === "denied" ? "Выключены в настройках Android"
                : appPermission ? "Ещё не запрашивались" : "…"}
            </span>
            . Звук и важность сообщений, звонков и комнат — в настройках Android: Приложения → Quazar → Уведомления.
          </p>
        ) : permission === "unsupported" && inAndroidApp() ? (
          <p className={s.hint} data-android-notify-hint>{ANDROID_NOTIFY_HINT}</p>
        ) : permission === "unsupported" && inIosApp() ? (
          <p className={s.hint} data-ios-notify-hint>{IOS_NOTIFY_HINT}</p>
        ) : (
          <p className={s.hint}>
            Статус в браузере: <span className={s.perm}>{permissionLabel}</span>
          </p>
        )}
        <label className={s.toggle}>
          <input
            type="checkbox"
            checked={prefs.enabled}
            onChange={(e) => {
              setNotifyPrefs({ enabled: e.target.checked });
              setPrefs(getNotifyPrefs());
              if (e.target.checked && appPush) {
                void syncAndroidPush({ ask: true }).then(() => androidPushPermission()).then(setAppPermission);
              } else if (e.target.checked) {
                void requestNotifyPermission().then((p) => {
                  setPermission(p);
                  void ensurePushSubscription();
                });
              }
            }}
          />
          <span className={s.toggleUi} />
          <span className={s.toggleLabel}>Уведомления о сообщениях</span>
        </label>
        <label className={s.toggle}>
          <input
            type="checkbox"
            checked={prefs.sound}
            disabled={!prefs.enabled}
            onChange={(e) => {
              setNotifyPrefs({ sound: e.target.checked });
              setPrefs(getNotifyPrefs());
              if (e.target.checked) void playSoftChime();
            }}
          />
          <span className={s.toggleUi} />
          <span className={s.toggleLabel}>Звук сообщений</span>
        </label>
        {permission !== "granted" && permission !== "unsupported" && (
          <div className={s.rowBtns}>
            <button
              type="button"
              className={s.primary}
              onClick={() =>
                void (async () => {
                  const result = await requestNotifyPermission();
                  setPermission(result);
                  if (result === "granted") {
                    setNotifyPrefs({ enabled: true, promptDismissed: true });
                    setPrefs(getNotifyPrefs());
                    void ensurePushSubscription();
                    setStatus("Уведомления включены");
                  } else if (result === "denied") {
                    setError("Браузер заблокировал уведомления. Разрешите их в настройках сайта.");
                  }
                })()
              }
            >
              Разрешить уведомления
            </button>
          </div>
        )}
      </section>

      <section className={s.card}>
        <p className={s.hint}>
          Не приходят уведомления или не слышно звонка — проверьте по шагам, что доходит до этого устройства.
          Звуки Созвездия (вход, стук, приглашения) — в разделе «Звук и звонки».
        </p>
        <div className={s.rowBtns}>
          <button type="button" className={s.secondary} onClick={() => useUiStore.getState().setSettingsSection("about")}>
            Проверить связь
          </button>
        </div>
      </section>
      {feedback}
    </>
  );
}

import { useCallback, useEffect, useState } from "react";
import { premiumApi, type PremiumInfo, type PremiumLimitName } from "../../api/premium";
import { usersApi } from "../../api/users";
import { useAuthStore } from "../../store/auth";
import BuyPremiumDialog from "../premium/BuyPremiumDialog";
import BusinessCard from "../premium/BusinessCard";
import PremiumBadge from "../premium/PremiumBadge";
import PremiumStatus from "../premium/PremiumStatus";
import { usePremiumKey } from "../premium/trial";
import p from "../premium/Premium.module.css";
import { useSettingsRun } from "./useSettingsRun";
import s from "../SettingsView.module.css";

type Column = "free" | "trial" | "premium";

/** Строки таблицы «Что даёт Premium»: лимит, подпись и как показать число. */
const LIMIT_ROWS: { name: PremiumLimitName; label: string; unit?: (n: number) => string }[] = [
  { name: "attachment_days", label: "Хранение файлов в чатах", unit: (n) => (n >= 365 ? "1 год" : `${n} дней`) },
  { name: "file_mb", label: "Размер одного файла", unit: (n) => `${n} МБ` },
  { name: "transcription_minutes", label: "Расшифровка голосовых в день", unit: (n) => `${n} мин` },
  { name: "scheduled", label: "Отложенные и напоминания" },
  { name: "pinned_chats", label: "Закреплённые чаты" },
  { name: "star_members", label: "Участников в своей Звезде" },
  { name: "gaming_satellites", label: "Спутников в игровой Звезде" },
  { name: "gaming_planets", label: "Постоянных Планет в игровой Звезде" },
  { name: "star_files_gb", label: "Место под файлы Звезды", unit: (n) => `${n} ГБ` },
  { name: "stickers", label: "Стикеров в своей Звезде" },
  { name: "emoji", label: "Эмодзи в своей Звезде" },
  { name: "sounds", label: "Звуков в своей Звезде" },
];

/** Quazar Premium: состояние, что даёт, пробный месяц и покупка по QR-коду. */
export default function PremiumSection() {
  const [info, setInfo] = useState<PremiumInfo | null>(null);
  const [buying, setBuying] = useState(false);
  const { busy, run, setStatus, setError, feedback } = useSettingsRun();

  const premiumKey = usePremiumKey();
  const load = useCallback(() => {
    premiumApi.get().then(setInfo).catch(() => setError("Не удалось загрузить Quazar Premium"));
  }, [setError]);
  // Premium выдали, пока раздел открыт, — показываем сразу, окно оплаты больше не нужно.
  useEffect(() => {
    setBuying(false);
    load();
  }, [load, premiumKey]);

  const startTrial = () =>
    void run(async () => {
      setInfo(await premiumApi.startTrial());
      // Значок у имени и подпись в профиле — сразу.
      useAuthStore.getState().setUser(await usersApi.me());
      setStatus("Пробный Quazar Premium подключён");
    });

  if (!info) return <>{feedback}</>;
  const column: Column = !info.active ? "free" : info.kind === "trial" ? "trial" : "premium";
  const limits = info.star_limits;
  const cell = (id: Column, value: string) => <td className={column === id ? p.mine : undefined}>{value}</td>;

  return (
    <>
      <section className={s.card}>
        <div className={p.hero}>
          <span className={p.heroStar}>
            <PremiumBadge size={30} />
          </span>
          <div>
            <div className={p.heroTitle}>Quazar Premium</div>
            <p className={p.status}>
              <PremiumStatus state={info} />
            </p>
          </div>
        </div>
        <div className={s.rowBtns}>
          {info.trial_available && (
            <button type="button" className={s.primary} disabled={busy} onClick={startTrial}>
              Попробовать бесплатно — {info.trial_days === 30 ? "1 месяц" : `${info.trial_days} дней`}
            </button>
          )}
          {!info.forever && (
            <button type="button" className={info.trial_available ? s.secondary : s.primary} onClick={() => setBuying(true)}>
              Купить
            </button>
          )}
        </div>
        {!info.trial_available && info.trial_unavailable_reason && !info.active && (
          <p className={s.hint}>{info.trial_unavailable_reason}</p>
        )}
      </section>

      <section className={s.card}>
        <h3 className={s.sectionTitle}>Что даёт Premium</h3>
        <table className={p.compare}>
          <thead>
            <tr>
              <th />
              <th>Бесплатно</th>
              <th>Пробный</th>
              <th>Premium</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Своих Звёзд</td>
              {cell("free", String(limits.free))}
              {cell("trial", String(limits.trial))}
              {cell("premium", String(limits.premium))}
            </tr>
            {LIMIT_ROWS.map((row) => {
              const value = info.limits?.[row.name];
              if (!value) return null;
              const show = (n: number) => (row.unit ? row.unit(n) : String(n));
              return (
                <tr key={row.name}>
                  <td>{row.label}</td>
                  {cell("free", show(value.free))}
                  {cell("trial", show(value.premium))}
                  {cell("premium", show(value.premium))}
                </tr>
              );
            })}
            <tr>
              <td>Темы оформления</td>
              {cell("free", "4")}
              {cell("trial", "все 10")}
              {cell("premium", "все 10")}
            </tr>
            <tr>
              <td>Свой фон чата</td>
              {cell("free", "—")}
              {cell("trial", "есть")}
              {cell("premium", "есть")}
            </tr>
            <tr>
              <td>Экран в 1440p, 60 к/с</td>
              {cell("free", "—")}
              {cell("trial", "есть")}
              {cell("premium", "есть")}
            </tr>
            <tr>
              <td>Значок у имени</td>
              {cell("free", "—")}
              {cell("trial", "есть")}
              {cell("premium", "есть")}
            </tr>
          </tbody>
        </table>
        <p className={s.hint}>
          {info.star_limit === null
            ? `Своих Звёзд: ${info.owned_stars}, без ограничения.`
            : `Своих Звёзд сейчас: ${info.owned_stars} из ${info.star_limit}.`}{" "}
          Значок Premium — зелёную звезду рядом с вашим именем — видят все.
        </p>
        <p className={s.hint}>
          Лимиты своих Звёзд (участники, каналы, место, стикеры) считаются по Premium владельца —
          им пользуются все участники Звезды.
        </p>
        <p className={s.hint}>
          Когда Premium закончится, ничего не удалится: Звёзды, стикеры и файлы останутся, просто
          новое сверх бесплатного лимита не добавить. Тема сменится на «Квазар» или «Пульсар» (и
          вернётся с Premium), свой фон чата уберётся в конце месяца. О конце пробного месяца
          напомнит Quazar_news_bot за 3 дня и в последний день.
        </p>
      </section>
      <BusinessCard />
      {feedback}
      {buying && (
        <BuyPremiumDialog info={info} trialAvailable={info.trial_available} onTrial={startTrial} onClose={() => setBuying(false)} />
      )}
    </>
  );
}

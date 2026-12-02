import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { adminApi, type AdminRoomVisit, type AdminUser, type AuthCount, type AuthEvent, type AuthEventKind, type AuthSummary } from "../../api/admin";
import Dialog from "../constellation/Dialog";
import { apiError } from "../constellation/rules";
import { visitEndedBadly, visitWhen } from "../constellation/visitText";
import { stamp } from "./stamp";
import s from "./BlackHole.module.css";

const KIND: Record<AuthEventKind, string> = {
  login: "Вход",
  login_failed: "Неудачный вход",
  rejected: "Сервер отказал",
  logout: "Выход",
  revoked: "Вход завершён",
  storage: "Хранилище",
};

/** Какие группы показывать в сводке и в каком порядке: сначала то, что объясняет «выкинуло». */
const GROUPS: [AuthEventKind, string][] = [
  ["rejected", "Сервер отказал в сессии"],
  ["revoked", "Входы завершили"],
  ["logout", "Вышли сами (по данным приложения)"],
  ["storage", "Браузер стёр вход (по данным приложения)"],
  ["login", "Входы"],
  ["login_failed", "Неудачные входы"],
];

const DAYS = [7, 30, 90];

const client = (e: AuthEvent) => e.client ?? (e.user_agent?.includes("Electron") ? "десктоп до журнала" : "—");

/** Сводка: почему выходят из аккаунта за последние дни. */
export function AuthSummaryView() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<AuthSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setError(null);
    adminApi.authSummary(days).then((value) => alive && setData(value)).catch((err) => alive && setError(apiError(err)));
    return () => { alive = false; };
  }, [days]);
  const group = (kind: AuthEventKind): AuthCount[] => data?.counts.filter((c) => c.event === kind) ?? [];
  return (
    <>
      <div className={s.toolbar}>
        <select className={s.select} value={days} aria-label="Период" onChange={(e) => setDays(Number(e.target.value))}>
          {DAYS.map((d) => <option key={d} value={d}>За {d} дней</option>)}
        </select>
      </div>
      {error && <div className={s.error}>{error}</div>}
      {data && (
        <>
          <p className={s.hint}>
            Журнал хранится {data.keep_days} дней. Подробности по человеку — кнопка «Журнал» во вкладке «Пользователи»: там же посещения комнат.
          </p>
          <div className={s.stats}>
            <div className={data.lost_on_device ? `${s.stat} ${s.statWarn}` : s.stat}>
              <span className={s.statValue}>{data.lost_on_device.toLocaleString("ru-RU")}</span>
              <span className={s.statLabel}>
                Входов, когда прежний вход ещё действовал ({data.lost_on_device_users} чел.): устройство потеряло вход само, сервер его не завершал
              </span>
            </div>
          </div>
          {GROUPS.map(([kind, title]) => {
            const rows = group(kind);
            if (!rows.length) return null;
            return (
              <section key={kind}>
                <h3 className={s.sectionTitle}>{title}</h3>
                <div className={s.list}>
                  {rows.map((c) => (
                    <div key={`${c.event}:${c.reason}`} className={s.row}>
                      <div className={s.main}>
                        <span className={s.name}>{c.label || c.reason || "—"}</span>
                        <span className={s.meta}>{c.events.toLocaleString("ru-RU")} раз · {c.users.toLocaleString("ru-RU")} чел.</span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
          {!data.counts.length && <p className={s.empty}>За эти дни записей нет</p>}
        </>
      )}
    </>
  );
}

type Entry = { at: string; auth: AuthEvent; visit?: undefined } | { at: string; visit: AdminRoomVisit; auth?: undefined };

/** Входы и посещения комнат одной лентой, новые сверху (визит стоит по времени входа в комнату). */
export function timeline(events: AuthEvent[], visits: AdminRoomVisit[]): Entry[] {
  return [
    ...events.map((auth) => ({ at: auth.at, auth })),
    ...visits.map((visit) => ({ at: visit.joined_at, visit })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** Журнал одного человека: входы, выходы, отказы сервера и посещения комнат. */
export function AuthLogDialog({ user, onClose }: { user: AdminUser; onClose(): void }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([adminApi.authEvents(user.id), adminApi.roomVisits(user.id)])
      .then(([events, visits]) => alive && setEntries(timeline(events, visits)))
      .catch((err) => alive && setError(apiError(err)));
    return () => { alive = false; };
  }, [user.id]);
  return createPortal(
    <Dialog title={`Журнал · @${user.username}${user.phone ? ` · ${user.phone}` : ""}`} onClose={onClose}>
      <p className={s.hint}>Входы, выходы и отказы сервера вперемешку с посещениями комнат — по времени, новые сверху.</p>
      {error && <div className={s.error}>{error}</div>}
      {!entries && !error && <p className={s.hint}>Загружаем…</p>}
      {entries && entries.length === 0 && <p className={s.empty}>Записей нет</p>}
      <div className={s.list}>
        {entries?.map((entry) => entry.visit ? <VisitRow key={entry.visit.id} v={entry.visit} /> : <EventRow key={entry.auth.id} e={entry.auth} />)}
      </div>
    </Dialog>,
    document.body,
  );
}

function EventRow({ e }: { e: AuthEvent }) {
  return (
    <div className={s.row}>
      <div className={s.main}>
        <span className={s.name}>
          <span className={e.event === "rejected" || e.event === "revoked" || e.event === "storage" ? `${s.badge} ${s.badgeDanger}` : s.badge}>{KIND[e.event]}</span>{" "}
          {e.label || e.reason || ""}
        </span>
        {e.detail && <span className={s.meta}>{e.detail}</span>}
        <span className={s.meta}>
          {stamp(e.at)} · {client(e)}
          {e.ip ? ` · ${e.ip}` : ""}
          {e.path ? ` · ${e.path}` : ""}
          {e.session_id ? ` · вход ${e.session_id.slice(0, 8)}` : ""}
        </span>
        {e.user_agent && <span className={s.meta} title={e.user_agent}>{e.user_agent}</span>}
      </div>
    </div>
  );
}

function VisitRow({ v }: { v: AdminRoomVisit }) {
  return (
    <div className={s.row}>
      <div className={s.main}>
        <span className={s.name}>
          <span className={visitEndedBadly(v.end_reason) ? `${s.badge} ${s.badgeDanger}` : s.badge}>Комната</span>{" "}
          «{v.channel_name || "без названия"}» · {v.star_kind === "work" ? "рабочая" : "игровая"} Звезда «{v.star_name}»
          {v.visitor ? " · по гостевой ссылке" : ""}
        </span>
        <span className={s.meta}>
          {visitWhen(v.joined_at, v.left_at)}
          {v.left_at ? ` · ${v.end_label || "—"}` : ""}
          {v.end_detail ? ` (${v.end_detail})` : ""}
        </span>
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { adminApi, type AdminRoomVisit, type AdminSession, type AdminUser, type AuthCount, type AuthEvent, type AuthEventKind, type AuthSummary } from "../../api/admin";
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
  agent: "AI-агент",
};

/** Какие группы показывать в сводке и в каком порядке: сначала то, что объясняет «выкинуло». */
const GROUPS: [AuthEventKind, string][] = [
  ["rejected", "Сервер отказал в сессии"],
  ["revoked", "Входы завершили"],
  ["logout", "Вышли сами (по данным приложения)"],
  ["storage", "Браузер стёр вход (по данным приложения)"],
  ["login", "Входы"],
  ["login_failed", "Неудачные входы"],
  ["agent", "AI-агенты"],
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
            Журнал хранится {data.keep_days} дней. Подробности по человеку — кнопка «Журнал» в разделе «Пользователи»: там же посещения комнат.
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

/** Журнал одного человека: лента входов и посещений комнат или сеансы — каждый вход от начала до конца. */
export function AuthLogDialog({ user, onClose }: { user: AdminUser; onClose(): void }) {
  const [view, setView] = useState<"timeline" | "sessions">("timeline");
  return createPortal(
    <Dialog title={`Журнал · @${user.username}${user.phone ? ` · ${user.phone}` : ""}`} onClose={onClose}>
      <nav className={s.tabs} aria-label="Вид журнала">
        <button type="button" className={view === "timeline" ? `${s.tab} ${s.tabOn}` : s.tab} onClick={() => setView("timeline")}>Хронология</button>
        <button type="button" className={view === "sessions" ? `${s.tab} ${s.tabOn}` : s.tab} onClick={() => setView("sessions")}>Сеансы</button>
      </nav>
      {view === "timeline" ? <Timeline userId={user.id} /> : <Sessions userId={user.id} />}
    </Dialog>,
    document.body,
  );
}

function Timeline({ userId }: { userId: string }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([adminApi.authEvents(userId), adminApi.roomVisits(userId)])
      .then(([events, visits]) => alive && setEntries(timeline(events, visits)))
      .catch((err) => alive && setError(apiError(err)));
    return () => { alive = false; };
  }, [userId]);
  return (
    <>
      <p className={s.hint}>Входы, выходы и отказы сервера вперемешку с посещениями комнат — по времени, новые сверху.</p>
      {error && <div className={s.error}>{error}</div>}
      {!entries && !error && <p className={s.hint}>Загружаем…</p>}
      {entries && entries.length === 0 && <p className={s.empty}>Записей нет</p>}
      <div className={s.list}>
        {entries?.map((entry) => entry.visit ? <VisitRow key={entry.visit.id} v={entry.visit} /> : <EventRow key={entry.auth.id} e={entry.auth} />)}
      </div>
    </>
  );
}

const SESSION_STATE: Record<AdminSession["state"], string> = { active: "Действует", ended: "Завершён", lost: "Потерян" };

function Sessions({ userId }: { userId: string }) {
  const [sessions, setSessions] = useState<AdminSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    adminApi.sessions(userId).then((list) => alive && setSessions(list)).catch((err) => alive && setError(apiError(err)));
    return () => { alive = false; };
  }, [userId]);
  return (
    <>
      <p className={s.hint}>Каждый вход от начала до конца: когда и почему закончился. «Потерян» — сервер вход не завершал, а браузер его забыл: время конца — последний заход.</p>
      {error && <div className={s.error}>{error}</div>}
      {!sessions && !error && <p className={s.hint}>Загружаем…</p>}
      {sessions && sessions.length === 0 && <p className={s.empty}>Сеансов нет</p>}
      <div className={s.list}>
        {sessions?.map((x) => (
          <div key={x.id} className={s.row}>
            <div className={s.main}>
              <span className={s.name} title={x.user_agent ?? undefined}>
                <span className={x.state === "lost" ? `${s.badge} ${s.badgeDanger}` : x.state === "active" ? s.badge : `${s.badge} ${s.badgeMuted}`}>
                  {SESSION_STATE[x.state]}
                </span>{" "}
                {x.device}
              </span>
              <span className={s.meta}>
                Начало: {x.started_at ? stamp(x.started_at) : "—"}{x.method ? ` · ${x.method}` : ""}
                {x.client ? ` · ${x.client}` : ""}{x.ip ? ` · ${x.ip}` : ""} · вход {x.id.slice(0, 8)}
              </span>
              <span className={s.meta}>Последний заход: {x.last_seen_at ? stamp(x.last_seen_at) : "—"}</span>
              {x.state !== "active" && (
                <span className={s.meta}>Конец: {x.ended_at ? stamp(x.ended_at) : "время неизвестно"} — {x.end_label}</span>
              )}
              {x.notes.map((note) => (
                <span key={`${note.at}:${note.text}`} className={s.meta}>{note.at ? `${stamp(note.at)} — ` : ""}{note.text}</span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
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
          «{v.channel_name || "без названия"}» · {{ work: "рабочая", gaming: "игровая", guide: "«Путеводная»" }[v.star_kind]} Звезда «{v.star_name}»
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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, MoreHorizontal } from "lucide-react";
import { adminApi, type AdminReport, type AdminStar, type AdminStats, type AdminUser } from "../../api/admin";
import SwipeBack from "../../navigation/SwipeBack";
import { usePhoneLayout } from "../../navigation/usePhoneLayout";
import UserAvatar from "../UserAvatar";
import Mark from "../constellation/Mark";
import Overview, { Numbers } from "./Overview";
import { HOLE_GROUPS, holeSection, waiting, type HoleSection } from "./sections";
import { useStarsStore } from "../../store/stars";
import { useUiStore } from "../../store/ui";
import { useAuthStore } from "../../store/auth";
import { useAdminStore } from "../../store/admin";
import { formatWhen } from "../../chat/when";
import { apiError } from "../constellation/rules";
import Tickets from "./Tickets";
import PremiumBadge from "../premium/PremiumBadge";
import PremiumGrantDialog, { businessLabel, premiumLabel, type Plan } from "./PremiumGrantDialog";
import BlockUserDialog from "./BlockUserDialog";
import News from "./News";
import ServerSettings from "./ServerSettings";
import TelescopePhrases from "./TelescopePhrases";
import BoardSounds from "./BoardSounds";
import { AuthLogDialog, AuthSummaryView } from "./AuthLog";
import { stamp } from "./stamp";
import {
  DEFAULT_DIR, PRESENCE_LABELS, SORT_LABELS, dirLabel, filterUsers, fullName, presenceOf, sortUsers,
  type PremiumFilter, type SortDir, type UserSort,
} from "./userList";
import page from "../settings/Settings.module.css";
import s from "./BlackHole.module.css";

const REASON: Record<string, string> = { spam: "Спам", abuse: "Оскорбления", fraud: "Мошенничество", other: "Другое" };

/** Когда человек был в сети: сейчас, отошёл, дата и время ухода или «ещё не заходил». */
const lastSeen = (u: AdminUser) =>
  presenceOf(u) === "online" ? "сейчас" : presenceOf(u) === "away" ? "отошёл" : u.last_seen_at ? stamp(u.last_seen_at) : "ещё не заходил";

const PRESENCES = ["online", "away", "offline"] as const;
const DOT_CLASS = { online: `${s.dot} ${s.dotOn}`, away: `${s.dot} ${s.dotAway}`, offline: s.dot };

/** «Чёрная дыра»: администрирование всего ресурса. Видна только его владельцам. */
export default function BlackHoleView() {
  const phone = usePhoneLayout();
  // На телефоне сначала список разделов со сводкой, на компьютере сразу «Обзор».
  const [picked, setPicked] = useState<HoleSection | null>(null);
  const section = picked ?? (phone ? null : "overview");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const reloadStats = useCallback(() => {
    void adminApi
      .me()
      .then((value) => {
        setStats(value);
        useAdminStore.getState().setStats(value);
      })
      .catch(() => {});
  }, []);
  useEffect(reloadStats, [reloadStats]);
  useEffect(() => {
    scrollRef.current?.scrollTo?.({ top: 0 });
  }, [section]);

  const nav = (
    <nav className={page.nav} aria-label="Разделы «Чёрной дыры»">
      {HOLE_GROUPS.map((group) => (
        <div key={group.title} className={page.navGroup} role="group" aria-label={group.title}>
          <div className={page.navGroupTitle} aria-hidden>{group.title}</div>
          <div className={page.navGroupItems}>
            {group.sections.filter(({ id }) => !phone || id !== "overview").map(({ id, title, Icon }) => {
              const { count, fresh } = waiting(id, stats);
              return (
                <button
                  key={id}
                  type="button"
                  className={page.navItem}
                  data-hole={id}
                  data-fresh={fresh || undefined}
                  aria-current={!phone && section === id ? "page" : undefined}
                  onClick={() => setPicked(id)}
                >
                  <span className={page.navIcon}><Icon size={18} aria-hidden /></span>
                  <span className={page.navText}>
                    <span className={page.navTitle}>{title}</span>
                  </span>
                  {count > 0 && <span className={fresh ? `${s.count} ${s.countFresh}` : s.count}>{count}</span>}
                  {phone && <ChevronRight size={18} className={page.chevron} aria-hidden />}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );

  if (phone && !section) {
    return (
      <div className={page.page}>
        <header className={page.bar}>
          <h2 className={page.title}>Чёрная дыра</h2>
        </header>
        <div className={page.scroll} ref={scrollRef}>
          <div className={page.phoneList}>
            {stats && <Numbers stats={stats} onOpen={setPicked} />}
            {nav}
          </div>
        </div>
      </div>
    );
  }

  const info = holeSection(section!);
  const content = (
    <div className={page.page}>
      <header className={page.bar}>
        {phone && (
          <button type="button" className={page.back} aria-label="Назад к разделам" onClick={() => setPicked(null)}>
            <ChevronLeft size={24} aria-hidden />
          </button>
        )}
        <h2 className={page.title}>{info.title}</h2>
      </header>
      <div className={page.scroll} ref={scrollRef}>
        <div className={s.body}>
          {section === "overview" && <Overview stats={stats} onOpen={setPicked} />}
          {section === "users" && <Users onChange={reloadStats} />}
          {section === "stars" && <Stars />}
          {section === "reports" && <Reports onChange={reloadStats} />}
          {section === "tickets" && <Tickets onChange={reloadStats} />}
          {section === "news" && <News onChange={reloadStats} />}
          {section === "auth" && <AuthSummaryView />}
          {section === "phrases" && <TelescopePhrases />}
          {section === "sounds" && <BoardSounds />}
          {section === "settings" && <ServerSettings />}
        </div>
      </div>
    </div>
  );

  if (phone) {
    return (
      <SwipeBack className={page.swipe} screenId={info.id} onBack={() => setPicked(null)}>
        {content}
      </SwipeBack>
    );
  }

  return (
    <div className={page.layout}>
      <aside className={page.side}>
        <header className={page.bar}>
          <h2 className={page.title}>Чёрная дыра</h2>
        </header>
        <div className={page.sideScroll}>{nav}</div>
      </aside>
      {content}
    </div>
  );
}

function Users({ onChange }: { onChange: () => void }) {
  const myId = useAuthStore((st) => st.user?.id);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "blocked" | "superusers">("all");
  // По умолчанию — по дате регистрации, сверху самые ранние.
  const [sort, setSort] = useState<UserSort>("registered");
  const [dir, setDir] = useState<SortDir>("asc");
  const [presence, setPresence] = useState<ReadonlySet<(typeof PRESENCES)[number]>>(new Set());
  const [premium, setPremium] = useState<PremiumFilter>("all");
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [premiumFor, setPremiumFor] = useState<{ user: AdminUser; plan: Plan } | null>(null);
  const [blockFor, setBlockFor] = useState<AdminUser | null>(null);
  // У кого раскрыты редкие действия: роль владельца и блокировка.
  const [moreFor, setMoreFor] = useState<string | null>(null);
  const [logFor, setLogFor] = useState<AdminUser | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const timer = setTimeout(() => {
      adminApi
        .allUsers({ q: q.trim() || undefined, filter })
        .then((list) => {
          if (!alive) return;
          setUsers(list);
          setError(null);
        })
        .catch((err) => alive && setError(apiError(err)))
        .finally(() => alive && setLoading(false));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [q, filter]);

  const shown = useMemo(
    () => (users ? sortUsers(filterUsers(users, presence, premium), sort, dir) : []),
    [users, presence, premium, sort, dir]
  );

  const act = async (fn: () => Promise<AdminUser>) => {
    setError(null);
    try {
      const updated = await fn();
      setUsers((list) => (list ?? []).map((u) => (u.id === updated.id ? updated : u)));
      onChange();
    } catch (err) {
      setError(apiError(err));
    }
  };

  return (
    <>
      <div className={s.toolbar}>
        <input className={s.input} type="search" value={q} placeholder="Ник, имя или телефон" onChange={(e) => setQ(e.target.value)} />
        <select className={s.select} value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="all">Все</option>
          <option value="blocked">Заблокированные</option>
          <option value="superusers">Владельцы ресурса</option>
        </select>
        <select className={s.select} value={premium} aria-label="Premium" onChange={(e) => setPremium(e.target.value as PremiumFilter)}>
          <option value="all">С Premium и без</option>
          <option value="yes">С Premium</option>
          <option value="no">Без Premium</option>
        </select>
      </div>
      <div className={s.toolbar}>
        <select
          className={s.select}
          value={sort}
          aria-label="Сортировка"
          onChange={(e) => {
            const next = e.target.value as UserSort;
            setSort(next);
            setDir(DEFAULT_DIR[next]);
          }}
        >
          {(Object.keys(SORT_LABELS) as UserSort[]).map((id) => (
            <option key={id} value={id}>{SORT_LABELS[id]}</option>
          ))}
        </select>
        <button type="button" className={s.btn} onClick={() => setDir(dir === "asc" ? "desc" : "asc")} title="Поменять порядок">
          <Mark icon={dir === "asc" ? ArrowUp : ArrowDown} /> {dirLabel(sort, dir)}
        </button>
        <div className={s.chips} role="group" aria-label="Статус">
          {PRESENCES.map((id) => (
            <button
              key={id}
              type="button"
              className={presence.has(id) ? `${s.chip} ${s.chipOn}` : s.chip}
              aria-pressed={presence.has(id)}
              onClick={() => {
                const next = new Set(presence);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                setPresence(next);
              }}
            >
              <span className={DOT_CLASS[id]} aria-hidden /> {PRESENCE_LABELS[id]}
            </button>
          ))}
        </div>
      </div>
      {error && <div className={s.error}>{error}</div>}
      {users && (
        <p className={s.hint}>
          {loading
            ? "Обновляем список…"
            : `${q.trim() || filter !== "all" || presence.size || premium !== "all" ? "Найдено" : "Всего"}: ${shown.length.toLocaleString("ru-RU")}`}
        </p>
      )}
      {!users && loading && <p className={s.hint}>Загружаем пользователей…</p>}
      <div className={s.list}>
        {shown.map((u) => (
          <div key={u.id} className={u.blocked_at ? `${s.row} ${s.rowBlocked}` : s.row}>
            <span className={s.face} title={PRESENCE_LABELS[presenceOf(u)].toLowerCase()}>
              <UserAvatar username={fullName(u) || u.username} size="sm" />
              <span className={`${DOT_CLASS[presenceOf(u)]} ${s.faceDot}`} aria-hidden />
            </span>
            <div className={s.main}>
              <span className={s.name}>
                {fullName(u) || <span className={s.nick}>имя не указано</span>} <span className={s.nick}>@{u.username}</span>
                {u.is_superuser && <span className={s.badge}>владелец ресурса</span>}
                {u.premium_kind && (
                  <span className={s.premiumBadge}>
                    <PremiumBadge size={11} /> {premiumLabel(u)}
                  </span>
                )}
                {u.business_kind && !u.is_superuser && <span className={s.badge}>{businessLabel(u)}</span>}
                {u.blocked_at && <span className={`${s.badge} ${s.badgeDanger}`}>заблокирован</span>}
              </span>
              <span className={s.meta}>
                Регистрация: {u.created_at ? stamp(u.created_at) : "—"} · В сети: {lastSeen(u)}
                {u.premium_kind ? "" : " · Premium нет"}
                {u.phone ? ` · ${u.phone}` : ""}
                {u.blocked_at ? ` · заблокирован ${formatWhen(u.blocked_at)}${u.blocked_reason ? `: ${u.blocked_reason}` : ""}` : ""}
              </span>
            </div>
            <div className={s.actions}>
              <button type="button" className={s.btn} onClick={() => setLogFor(u)}>
                Журнал
              </button>
              {!u.is_superuser && (
                <button type="button" className={s.btn} onClick={() => setPremiumFor({ user: u, plan: "premium" })}>
                  {u.premium_kind ? "Premium…" : "Выдать Premium"}
                </button>
              )}
              <button
                type="button"
                className={`${s.btn} ${s.btnIcon}`}
                aria-label={`Ещё действия: @${u.username}`}
                title="Ещё действия"
                aria-expanded={moreFor === u.id}
                onClick={() => setMoreFor(moreFor === u.id ? null : u.id)}
              >
                <MoreHorizontal size={18} aria-hidden />
              </button>
            </div>
            {moreFor === u.id && (
              <div className={`${s.actions} ${s.more}`} role="group" aria-label={`Действия с @${u.username}`}>
                {u.id !== myId &&
                  (u.blocked_at ? (
                    <button type="button" className={s.btn} onClick={() => void act(() => adminApi.unblock(u.id))}>
                      Разблокировать
                    </button>
                  ) : (
                    !u.is_superuser && (
                      <button
                        type="button"
                        className={`${s.btn} ${s.btnDanger}`}
                        onClick={() => setBlockFor(u)}
                      >
                        Заблокировать
                      </button>
                    )
                  ))}
                {!u.is_superuser && !u.blocked_at && (
                  <button type="button" className={s.btn} onClick={() => setPremiumFor({ user: u, plan: "business" })}
                    title="С подпиской «Бизнес» создают «Путеводные»">
                    {u.business_kind ? "«Бизнес»…" : "Выдать «Бизнес»"}
                  </button>
                )}
                {!u.blocked_at &&
                  (u.is_superuser ? (
                    <button
                      type="button"
                      className={s.btn}
                      onClick={() => {
                        if (window.confirm(`Снять с @${u.username} роль владельца ресурса?`)) void act(() => adminApi.revoke(u.id));
                      }}
                    >
                      Снять роль
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={s.btn}
                      onClick={() => {
                        if (window.confirm(`Сделать @${u.username} владельцем ресурса? Появится доступ к «Чёрной дыре» и власть в любой Звезде.`)) {
                          void act(() => adminApi.grant(u.id));
                        }
                      }}
                    >
                      Сделать владельцем
                    </button>
                  ))}
              </div>
            )}
          </div>
        ))}
        {users && shown.length === 0 && <p className={s.empty}>Никого не нашлось</p>}
        {logFor && <AuthLogDialog user={logFor} onClose={() => setLogFor(null)} />}
        {blockFor && (
          <BlockUserDialog
            user={blockFor}
            onClose={() => setBlockFor(null)}
            onDone={(next) => {
              setBlockFor(null);
              setUsers((list) => list?.map((item) => (item.id === next.id ? next : item)) ?? list);
              onChange();
            }}
          />
        )}
        {premiumFor && (
          <PremiumGrantDialog
            user={premiumFor.user}
            plan={premiumFor.plan}
            onClose={() => setPremiumFor(null)}
            onDone={(next) => {
              setPremiumFor(null);
              setUsers((list) => list?.map((item) => (item.id === next.id ? next : item)) ?? list);
            }}
          />
        )}
      </div>
    </>
  );
}

function Stars() {
  const [q, setQ] = useState("");
  const [stars, setStars] = useState<AdminStar[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      adminApi
        .stars(q.trim())
        .then((list) => alive && setStars(list))
        .catch((err) => alive && setError(apiError(err)));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [q]);

  const open = (star: AdminStar) => {
    useUiStore.getState().setTab("stars");
    void useStarsStore.getState().selectStar(star.id);
  };

  const [joining, setJoining] = useState<string | null>(null);
  const join = async (star: AdminStar) => {
    setJoining(star.id);
    setError(null);
    try {
      await useStarsStore.getState().joinAsSuperuser(star.id);
      setStars((list) => list?.map((item) => (item.id === star.id ? { ...item, i_am_member: true, member_count: item.member_count + 1 } : item)) ?? list);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setJoining(null);
    }
  };

  return (
    <>
      <div className={s.toolbar}>
        <input className={s.input} type="search" value={q} placeholder="Название Звезды" onChange={(e) => setQ(e.target.value)} />
      </div>
      <p className={s.hint}>
        В любой Звезде вы действуете как её владелец. Если вы не участник, вас нет в списке участников, а
        изменения в ней видны после обновления. «Вступить» — стать участником любой Звезды без приглашения:
        она появится в вашем Созвездии.
      </p>
      {error && <div className={s.error}>{error}</div>}
      <div className={s.list}>
        {stars?.map((st) => (
          <div key={st.id} className={s.row}>
            <div className={s.main}>
              <span className={s.name}>
                {st.name} <span className={s.nick}>{{ work: "работа", gaming: "игры", guide: "путеводная" }[st.kind]}</span>
                {st.i_am_member && <span className={s.badge}>вы участник</span>}
              </span>
              <span className={s.meta}>
                владелец {st.owner_name ? `@${st.owner_name}` : "—"} · участников {st.member_count} · с {formatWhen(st.created_at)}
              </span>
            </div>
            <div className={s.actions}>
              {!st.i_am_member && (
                <button type="button" className={s.btn} disabled={joining === st.id} onClick={() => void join(st)}>
                  {joining === st.id ? "Вступаем…" : "Вступить"}
                </button>
              )}
              <button type="button" className={s.btn} onClick={() => open(st)}>
                Открыть
              </button>
            </div>
          </div>
        ))}
        {stars && stars.length === 0 && <p className={s.empty}>Звёзд не нашлось</p>}
      </div>
    </>
  );
}

function Reports({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState<"open" | "all">("open");
  const [reports, setReports] = useState<AdminReport[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    adminApi
      .reports(status)
      .then(setReports)
      .catch((err) => setError(apiError(err)));
  }, [status]);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      load();
      onChange();
    } catch (err) {
      setError(apiError(err));
    }
  };

  return (
    <>
      <div className={s.toolbar}>
        <select className={s.select} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="open">Ждут разбора</option>
          <option value="all">Все</option>
        </select>
      </div>
      {error && <div className={s.error}>{error}</div>}
      <div className={s.list}>
        {reports?.map((r) => (
          <div key={r.id} className={s.report}>
            <div className={s.name}>
              {REASON[r.reason] ?? r.reason}: {r.reporter ? `@${r.reporter.username}` : "—"} → {r.target ? `@${r.target.username}` : "удалённый аккаунт"}
              {r.resolved_at && <span className={s.badge}>разобрана</span>}
              {r.target?.blocked_at && <span className={`${s.badge} ${s.badgeDanger}`}>заблокирован</span>}
            </div>
            <div className={s.meta}>{formatWhen(r.created_at)}</div>
            {r.comment && <p className={s.comment}>{r.comment}</p>}
            {r.evidence.length > 0 && (
              <div className={s.evidence}>
                {r.evidence.map((e, i) => (
                  <div key={i} className={e.sender === "them" ? s.evThem : s.evMe}>
                    <b>{e.sender === "them" ? r.target?.username ?? "нарушитель" : r.reporter?.username ?? "автор жалобы"}:</b> {e.text}
                  </div>
                ))}
              </div>
            )}
            <div className={s.actions}>
              {r.target && !r.target.blocked_at && !r.target.is_superuser && (
                <button
                  type="button"
                  className={`${s.btn} ${s.btnDanger}`}
                  onClick={() => {
                    if (window.confirm(`Заблокировать @${r.target!.username} на всём ресурсе?`)) {
                      void run(() => adminApi.block(r.target!.id, `Жалоба: ${REASON[r.reason] ?? r.reason}`));
                    }
                  }}
                >
                  Заблокировать нарушителя
                </button>
              )}
              {!r.resolved_at && (
                <button type="button" className={s.btn} onClick={() => void run(() => adminApi.resolve(r.id))}>
                  Закрыть жалобу
                </button>
              )}
            </div>
          </div>
        ))}
        {reports && reports.length === 0 && <p className={s.empty}>{status === "open" ? "Новых жалоб нет" : "Жалоб нет"}</p>}
      </div>
    </>
  );
}

import UnreadBadge from "../chat/UnreadBadge";
import { openHelp } from "../../help/store";
import { useState, type ReactNode } from "react";
import {
  Armchair, Bell, BellOff, CalendarDays, ChevronDown, CircleHelp, Folder, Headphones, House, KeyRound, Link2,
  ListTodo, Lock, Map as MapIcon, Megaphone, MonitorUp, Plus, Telescope, Ticket, Turtle, Users,
} from "lucide-react";
import type { ChannelKind, StarChannel, StarDetail } from "../../api/stars";
import { useDoorsStore } from "../../store/doors";
import { sortChannels, useStarsStore } from "../../store/stars";
import { IconContacts, IconGear, IconPlanet, IconSatellite, IconSovietStar } from "../icons";
import { usePresenceStore } from "../../store/presence";
import { useVoiceStore } from "../../store/voice";
import { ActiveTime, activeSince } from "./ActiveTime";
import { apiError, can, channelLimit, countsTowardLimit, doorLabel, HIDDEN_PEOPLE_HINT, initials, KIND_LABEL, latestPass, passUntil, presenceAvatar, presenceName, ROLE_LABEL, splitHidden } from "./rules";
import { starsApi } from "../../api/stars";
import { VoiceBar } from "./VoiceBar";
import { placeNouns, roomWords } from "./words";
import { currentBooking, doorSign, hhmm, useBookings } from "./work";
import NotifyDialog from "../NotifyDialog";
import { channelLevel, starLevel, STAR_DEFAULT, useNotifyStore } from "../../notifications/levels";
import QuietMarks from "./QuietMarks";
import HandMark from "./HandMark";
import Button from "../ui/Button";
import { planetColor } from "./orbitLayout";
import { plural } from "./repeat";
import s from "./Constellation.module.css";
import m from "./StarMenu.module.css";
import { compareNames } from "../../utils/profile";
import { useUiStore } from "../../store/ui";
import { groupByFloor } from "./office";

interface Props {
  detail: StarDetail;
  activeChannelId: string | null;
  /** Открыт «Обзор» (Звёзды «Работа»). */
  overviewActive?: boolean;
  onOpenOverview?: () => void;
  /** Открыта карта офиса (Звёзды «Работа»). */
  mapActive?: boolean;
  onOpenMap?: () => void;
  /** Открыт раздел «Файлы». */
  filesActive?: boolean;
  onOpenFiles: () => void;
  stargazerActive?: boolean;
  onOpenStargazer?: () => void;
  telescopeActive?: boolean;
  onOpenTelescope?: () => void;
  tasksActive?: boolean;
  onOpenTasks?: () => void;
  onOpenChannel: (channel: StarChannel) => void;
  onAddChannel: (kind: ChannelKind) => void;
  /** Добавить комнату на этаж (Звёзды «Работа»). */
  onAddRoom?: (floorId: string) => void;
  onEditChannel: (channel: StarChannel) => void;
  onOpenSettings: (tab?: "invites") => void;
  /** Показать или скрыть участников со статусами. */
  onToggleMembers: () => void;
  membersOpen: boolean;
}

/** Сколько людей сейчас внутри: зелёные человечки с числом. */
function PeopleCount({ count }: { count: number }) {
  return (
    <span className={m.people} role="img" aria-label={`Людей внутри: ${count}`}>
      <Users size={14} aria-hidden />
      {count}
    </span>
  );
}

/** Лицо в строке Комнаты: фото или буквы; говорящий — в зелёном кольце. */
function Face({ name, url, talking }: { name: string; url: string | null; talking: boolean }) {
  return (
    <span className={talking ? `${m.face} ${m.faceTalking}` : m.face} title={name}
      role="img" aria-label={talking ? `${name} говорит` : name}>
      {url ? <img src={url} alt="" loading="lazy" /> : initials(name)}
    </span>
  );
}

/** Особенность канала маленьким значком после названия. */
function Mark({ icon: Icon, label }: { icon: typeof Lock; label: string }) {
  return <span className={m.mark} role="img" aria-label={label} title={label}><Icon size={13} aria-hidden /></span>;
}

/** Сколько лиц помещается в строке Комнаты рядом с названием. */
const FACES = 3;

export default function ChannelSidebar({
  detail,
  activeChannelId,
  onOpenChannel,
  onAddChannel,
  onAddRoom,
  onEditChannel,
  onOpenSettings,
  overviewActive = false,
  onOpenOverview,
  mapActive = false,
  onOpenMap,
  filesActive = false,
  onOpenFiles,
  stargazerActive,
  onOpenStargazer,
  telescopeActive,
  onOpenTelescope,
  tasksActive = false,
  onOpenTasks,
  onToggleMembers,
  membersOpen,
}: Props) {
  // Сколько участников сейчас на связи (в сети или отошли) — на кнопке «Участники».
  const onlineCount = usePresenceStore(
    (st) => detail.members.filter((m) => st.byId[m.user.id]?.online).length
  );
  const unread = useStarsStore((st) => st.unread);
  const [tempError, setTempError] = useState<string | null>(null);
  // Кто говорит — знаем только на той Планете, где мы сами (голос идёт через нас).
  const voiceChannelId = useVoiceStore((st) => (st.status === "idle" ? null : st.channelId));
  const speakingKey = useVoiceStore((st) =>
    st.peers
      .filter((p) => p.speaking && p.micOn)
      .map((p) => p.userId)
      .join(",")
  );
  const speaking = new Set(speakingKey ? speakingKey.split(",") : []);
  const channels = sortChannels(detail.channels);
  const manage = can(detail, "manage_channels");
  const { bookings, now } = useBookings(detail);
  const notifySettings = useNotifyStore((st) => st.settings);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const starQuiet = starLevel(notifySettings, detail.id) === "none";
  const collapsedFloors = useUiStore((st) => st.collapsedFloorIds);
  const visitor = detail.my_role === "visitor";
  const visitorUntil = visitor ? latestPass(detail) : null;
  const toggleFloor = useUiStore((st) => st.toggleFloor);
  const collapsedSections = useUiStore((st) => st.collapsedStarSections);
  const toggleSection = useUiStore((st) => st.toggleStarSection);
  // Открыт сам канал, а не «Обзор», карта, «Файлы» или «Задачи»: тогда его строку и подсвечиваем.
  const isOpenChannel = (c: StarChannel) => c.id === activeChannelId && !overviewActive && !mapActive && !filesActive && !tasksActive;

  const row = (c: StarChannel, kind: ChannelKind) => {
    const count = unread[c.id]?.count ?? 0;
    const mentionCount = unread[c.id]?.mentions ?? 0;
    const quiet = channelLevel(notifySettings, detail.id, c.id, Date.now(), kind === "planet") === "none";
    const everyone = kind === "planet" ? detail.voice?.[c.id] ?? [] : [];
    const { shown, hidden } = splitHidden(everyone);
    const inside = [...shown].sort((a, b) => compareNames(presenceName(detail, a), presenceName(detail, b)));
    // Подробно, со всеми значками, — открытая Комната и та, где вы сейчас; остальные — одной строкой.
    const detailed = everyone.length > 0 && (isOpenChannel(c) || c.id === voiceChannelId);
    const more = everyone.length - Math.min(inside.length, everyone.length > FACES ? FACES - 1 : FACES);
    const pass = passUntil(detail, c.id);
    const busy = kind === "planet" ? currentBooking(bookings, c.id, now) : null;
    const sign = kind === "planet" ? doorSign(c, now) : null;
    return (
      <div key={c.id}>
        <button
          type="button"
          className={`${m.item} ${kind === "planet" ? m.room : ""} ${isOpenChannel(c) ? m.active : ""}`}
          aria-current={isOpenChannel(c) ? "page" : undefined}
          onClick={() => onOpenChannel(c)}
          onDoubleClick={
            kind === "planet"
              ? () => void useDoorsStore.getState().enterRoom(detail, c)
              : manage && !c.shared_from
                ? () => onEditChannel(c)
                : undefined
          }
          title={
            kind === "planet"
              ? [
                  c.temporary ? "Временная Планета: исчезнет, когда все уйдут. В лимит Планет не входит." : "",
                  everyone.length ? `Внутри ${everyone.length} из ${c.capacity ?? 10}${inside.length ? `: ${inside.map((p) => presenceName(detail, p)).join(", ")}` : ""}` : "",
                  busy ? `Занято до ${hhmm(busy.ends_at)}: «${busy.title}»` : "",
                  sign ? `Табличка: ${sign.icon} ${sign.text}` : "",
                  pass ? `По гостевой ссылке до ${pass}` : "",
                  `Двойной клик — ${roomWords(detail.kind, c.name).enter}`,
                ]
                  .filter(Boolean)
                  .join("\n")
              : c.shared_from
                ? `Общий Спутник Звезды «${c.shared_from.name}»`
                : c.shared_with?.length
                  ? `Общий с ${c.shared_with.map((x) => `«${x.name}»`).join(", ")}`
                  : undefined
          }
        >
          {kind === "satellite" ? (
            <IconSatellite />
          ) : (
            <span className={everyone.length ? m.planet : `${m.planet} ${m.planetEmpty}`} style={{ background: planetColor(c.id) }}>
              {c.room_kind === "lobby" ? (
                <Armchair size={17} aria-hidden />
              ) : (
                // Временная Планета — зеркальная иконка: видно сразу, что она не постоянная и в лимит не входит.
                <IconPlanet size={19} className={c.temporary ? s.planetTemporary : undefined} />
              )}
              {!detailed && inside.some((p) => p.hand) && <HandMark size={18} corner />}
            </span>
          )}
          <span className={m.text}>
            <span className={m.title}>
              <span className={count ? `${m.name} ${m.nameUnread}` : m.name}>{c.name}</span>
              {c.room_kind !== "lobby" && (c.access === "invite" || c.access === "gathering") && <Mark icon={Lock} label={doorLabel(c.access)} />}
              {c.room_kind !== "lobby" && c.access === "personal" && <Mark icon={KeyRound} label={doorLabel(c.access)} />}
              {c.listen_only && <Mark icon={Headphones} label="Только слушать" />}
              {!!c.slow_mode_sec && <Mark icon={Turtle} label="Медленный режим" />}
              {c.announcement && <Mark icon={Megaphone} label="Объявления" />}
              {(c.shared_from || !!c.shared_with?.length) && <Mark icon={Link2} label="Общий Спутник" />}
              {quiet && <Mark icon={BellOff} label="Уведомления выключены" />}
              {sign && <span className={m.mark} title={sign.text}>{sign.icon}</span>}
              {pass && <Mark icon={Ticket} label={`По гостевой ссылке до ${pass}`} />}
            </span>
            {kind === "planet" && (
              <span className={everyone.length ? `${m.sub} ${m.subLive}` : m.sub}>
                {everyone.length > 0 ? (
                  <>
                    <span className={m.subText}>
                      {detailed || !inside.length
                        ? `${everyone.length} из ${c.capacity ?? 10}`
                        : inside.map((p) => presenceName(detail, p).split(" ")[0]).join(", ")}
                    </span>
                    {detailed && <ActiveTime since={activeSince(detail, c.id)} />}
                  </>
                ) : busy ? (
                  <><CalendarDays size={12} aria-hidden /> <span className={m.subText}>Занято до {hhmm(busy.ends_at)}</span></>
                ) : (
                  "Никого"
                )}
              </span>
            )}
          </span>
          {!detailed && inside.some((p) => p.screen_sharing) && <Mark icon={MonitorUp} label="Показывают экран" />}
          {!detailed && everyone.length > 0 && (
            <span className={m.faces}>
              {inside.slice(0, everyone.length > FACES ? FACES - 1 : FACES).map((p) => (
                <Face key={p.user_id} name={presenceName(detail, p)} url={presenceAvatar(detail, p)}
                  talking={c.id === voiceChannelId && speaking.has(p.user_id)} />
              ))}
              {more > 0 && <span className={m.face} title={hidden ? HIDDEN_PEOPLE_HINT : undefined}>+{more}</span>}
            </span>
          )}
          <UnreadBadge count={count} mentions={mentionCount} quiet={quiet} />
        </button>
        {detailed && (
          <div className={s.presence}>
            {inside.map((p) => {
              const name = presenceName(detail, p);
              const talking = c.id === voiceChannelId && speaking.has(p.user_id);
              return (
                <div key={p.user_id} className={s.presenceRow}>
                  <span
                    className={talking ? `${s.presenceDot} ${s.presenceDotSpeaking}` : s.presenceDot}
                    aria-label={talking ? `${name} говорит` : undefined}
                  >
                    {initials(name)}
                  </span>
                  <span className={s.presenceName}>{name}</span>
                  {p.hand && <HandMark size={18} />}
                  {p.visitor && <Mark icon={Ticket} label="Гость по ссылке, не участник Звезды" />}
                  {p.is_host && c.access === "invite" && c.room_kind !== "lobby" && (
                    <span title="Главный в комнате: впускает и зовёт">👑</span>
                  )}
                  {p.screen_sharing && <Mark icon={MonitorUp} label="Показывает экран" />}
                  <QuietMarks of={p} size={16} />
                </div>
              );
            })}
            {hidden > 0 && (
              <div className={s.presenceRow} title={HIDDEN_PEOPLE_HINT}>
                <span className={s.presenceDot} aria-hidden>🙈</span>
                <span className={s.presenceName}>
                  {inside.length ? `и ещё ${hidden} — скрыто` : "Кто внутри — скрыто"}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  // Рабочая Звезда: комнаты по этажам. Единственный этаж не сворачивается.
  const floorList = (rooms: StarChannel[]) => {
    const groups = groupByFloor(rooms, detail.floors);
    const single = groups.length <= 1;
    return groups.map(({ floor, rooms: onFloor }) => {
      const open = single || !collapsedFloors.includes(floor.id);
      const people = onFloor.reduce((n, c) => n + (detail.voice?.[c.id]?.length ?? 0), 0);
      const unreadCount = onFloor.reduce((n, c) => n + (unread[c.id]?.count ?? 0), 0);
      // В свёрнутом этаже оставляем открытую сейчас комнату — чтобы не терять, где ты.
      const shown = open ? onFloor : onFloor.filter(isOpenChannel);
      return (
        <div key={floor.id}>
          <div className={open ? m.floor : `${m.floor} ${m.floorClosed}`}>
            {single ? (
              <span className={m.floorTitle}>
                <span className={m.ellipsis}>{floor.name}</span>
                {floor.access === "none" && <Mark icon={Lock} label="Этаж закрыт" />}
              </span>
            ) : (
              <button
                type="button"
                className={`${m.floorTitle} ${m.floorToggle}`}
                onClick={() => toggleFloor(floor.id)}
                aria-expanded={open}
                title={open ? "Свернуть этаж" : "Развернуть этаж"}
              >
                <ChevronDown size={16} className={open ? m.chevron : `${m.chevron} ${m.chevronClosed}`} aria-hidden />
                <span className={m.ellipsis}>{floor.name}</span>
                {floor.access === "none" && <Mark icon={Lock} label="Этаж закрыт" />}
                {!open && unreadCount > 0 && <span className={s.floorUnread} role="img" aria-label="Есть непрочитанные" />}
              </button>
            )}
            {people > 0 ? <PeopleCount count={people} /> : <span className={m.free}>свободно</span>}
            {manage && onAddRoom && (
              <button
                type="button"
                className={m.add}
                onClick={() => onAddRoom(floor.id)}
                title={`Добавить комнату: ${floor.name}`}
                aria-label={`Добавить комнату: ${floor.name}`}
              >
                <Plus size={16} aria-hidden />
              </button>
            )}
          </div>
          {(shown.length > 0 || open) && (
            <div>
              {shown.map((c) => row(c, "planet"))}
              {onFloor.length === 0 && <div className={m.none}>Комнат нет</div>}
            </div>
          )}
        </div>
      );
    });
  };

  /** Раздел без содержимого внутри списка — просто строка. */
  const link = (icon: ReactNode, title: string, active: boolean, onClick: () => void, tour?: string) => (
    <button
      type="button"
      className={active ? `${m.item} ${m.active}` : m.item}
      aria-current={active ? "page" : undefined}
      data-tour={tour}
      onClick={onClick}
    >
      {icon}
      <span className={m.text}>{title}</span>
    </button>
  );

  /** Раздел-карточка: «Чаты», «Офис» или «Планеты». extra — то, что стоит в разделе кроме каналов. */
  const section = (kind: ChannelKind, title: string, extra?: { before?: ReactNode; after?: ReactNode }) => {
    const list = channels.filter((c) => c.kind === kind);
    const limit = channelLimit(detail, kind);
    const used = list.filter(countsTowardLimit).length;
    const full = limit !== null && used >= limit;
    const byFloor = kind === "planet" && detail.kind === "work";
    const key = `${detail.id}:${kind}`;
    const open = !collapsedSections.includes(key);
    const hasUnread = list.some((c) => (unread[c.id]?.count ?? 0) > 0);
    const people = kind === "planet" ? list.reduce((n, c) => n + (detail.voice?.[c.id]?.length ?? 0), 0) : 0;
    const addLabel = kind === "satellite" ? "Добавить Спутник" : `Добавить ${placeNouns(detail.kind).acc}`;
    return (
      <section className={m.card} aria-label={title}>
        <div className={m.header} data-tour={`star-section-${kind}`}>
          <button
            type="button"
            className={m.toggle}
            onClick={() => toggleSection(key)}
            aria-expanded={open}
            title={open ? `Свернуть «${title}»` : `Развернуть «${title}»`}
          >
            <span className={m.text}>
              {title}
              {limit !== null && ` · ${used}/${limit}`}
            </span>
            {!open && hasUnread && <span className={s.floorUnread} aria-label="Есть непрочитанные" />}
            {!open && people > 0 && <PeopleCount count={people} />}
            <ChevronDown size={16} className={open ? m.chevron : `${m.chevron} ${m.chevronClosed}`} aria-hidden />
          </button>
          {manage && (
            <button
              type="button"
              className={m.add}
              onClick={() => onAddChannel(kind)}
              disabled={full}
              title={full ? `В игровой Звезде не больше ${limit}` : addLabel}
              aria-label={addLabel}
            >
              <Plus size={18} aria-hidden />
            </button>
          )}
        </div>
        {/* В свёрнутом разделе остаётся открытый сейчас канал — чтобы не терять, где ты. */}
        {!open && list.filter(isOpenChannel).map((c) => row(c, kind))}
        {open && (
          <>
            {extra?.before}
            {byFloor ? floorList(list) : list.map((c) => row(c, kind))}
            {list.length === 0 && !(byFloor && detail.floors.length > 0) && (
              <div className={m.none}>
                {kind === "satellite" ? "Спутников нет" : `${placeNouns(detail.kind).manyGen} нет`}
              </div>
            )}
            {extra?.after}
          </>
        )}
      </section>
    );
  };

  const temporaryPlanet = (
    <>
      <button
        type="button"
        className={m.item}
        data-tour="star-temp"
        title="Своя Планета на время: исчезнет, когда все уйдут. В лимит Планет не входит."
        onClick={() =>
          void starsApi
            .temporaryPlanet(detail.id)
            .then((planet) => useDoorsStore.getState().enterRoom(detail, planet))
            .catch((err) => setTempError(apiError(err)))
        }
      >
        <Plus size={18} aria-hidden />
        <span className={m.text}>Временная Планета</span>
      </button>
      {tempError && (
        <div className={s.error} style={{ padding: "4px 10px" }}>
          {tempError}
        </div>
      )}
    </>
  );

  const aiRows = (
    <>
      {onOpenStargazer && (
        <button type="button" className={stargazerActive ? `${m.item} ${m.active}` : m.item}
          aria-current={stargazerActive ? "page" : undefined} onClick={onOpenStargazer}>
          <span className={m.ai} aria-hidden><IconSovietStar size={18} /></span>
          <span className={m.text}>Звездочёт</span>
          <span className={m.ai}>AI</span>
        </button>
      )}
      {onOpenTelescope && (
        <button type="button" className={telescopeActive ? `${m.item} ${m.active}` : m.item}
          aria-current={telescopeActive ? "page" : undefined} onClick={onOpenTelescope}>
          <span className={m.ai} aria-hidden><Telescope size={18} /></span>
          <span className={m.text}>Телескоп</span>
          <span className={m.ai}>AI</span>
        </button>
      )}
    </>
  );

  const mapRow = onOpenMap && (
    <button
      type="button"
      className={mapActive ? `${m.item} ${m.active}` : m.item}
      aria-current={mapActive ? "page" : undefined}
      data-tour="star-map"
      onClick={onOpenMap}
    >
      <MapIcon size={18} aria-hidden />
      <span className={m.text}>Карта офиса</span>
    </button>
  );

  return (
    <div className={s.sidebar}>
      <div className={s.sidebarHeader}>
        <div className={s.starTitle} data-tour="star-header">
          <span className={s.starName} title={detail.name}>{detail.name}</span>
          <span className={s.starMeta} title={visitor ? undefined : `${KIND_LABEL[detail.kind]}, вы — ${ROLE_LABEL[detail.my_role].toLowerCase()}`}>
            {visitor
              ? `${ROLE_LABEL.visitor}${visitorUntil ? ` до ${visitorUntil}` : ""}`
              : `Звезда · ${detail.member_count} ${plural(detail.member_count, "участник", "участника", "участников")}`}
          </span>
        </div>
        {!visitor && (<>
        <button
          type="button"
          className={`${m.tool} ${s.membersBtn} ${membersOpen ? m.toolActive : ""}`}
          onClick={onToggleMembers}
          aria-label={`Участники: ${detail.member_count}, на связи ${onlineCount}`}
          aria-pressed={membersOpen}
          data-tour="star-members"
          title="Участники и их статусы"
        >
          <IconContacts size={18} />
          {onlineCount > 0 && <span className={s.membersBadge}>{onlineCount}</span>}
        </button>
        <button
          type="button"
          className={m.tool}
          onClick={() => setNotifyOpen(true)}
          aria-label="Уведомления Звезды"
          data-tour="star-notify"
          title="Уведомления Звезды"
        >
          {starQuiet ? <BellOff size={18} aria-hidden /> : <Bell size={18} aria-hidden />}
        </button>
        <button
          type="button"
          className={m.tool}
          onClick={() => onOpenSettings()}
          aria-label="Настройки Звезды"
          data-tour="star-settings"
          title="Настройки Звезды"
        >
          <IconGear />
        </button>
        </>)}
      </div>
      <div className={s.channels}>
        {visitor ? (
          <p className={s.hint} style={{ padding: "4px 10px" }}>
            Вас пригласили гостевой ссылкой: в этой Звезде вам видна только эта Комната, пока
            ссылка действует. Участником Звезды вы не стали.
          </p>
        ) : (
          <>
            {onOpenOverview && (
              <div className={m.card}>{link(<House size={18} aria-hidden />, "Обзор", overviewActive, onOpenOverview)}</div>
            )}
            {section("satellite", "Чаты", { after: aiRows })}
            <div className={m.card}>
              {link(<Folder size={18} aria-hidden />, "Файлы", filesActive, onOpenFiles, "star-files")}
              {onOpenTasks && link(<ListTodo size={18} aria-hidden />, "Задачи", tasksActive, onOpenTasks)}
            </div>
          </>
        )}
        {detail.kind === "work"
          ? section("planet", "Офис", { before: mapRow })
          : section("planet", "Планеты", { after: detail.kind === "gaming" && temporaryPlanet })}
      </div>
      <div className={s.sidebarFooter} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <VoiceBar />
        {can(detail, "invite") && (
          <Button className={s.wide} data-tour="star-invite" onClick={() => onOpenSettings("invites")}>
            Пригласить людей
          </Button>
        )}
        {detail.kind === "work" && (
          <button type="button" className={s.helpLink} onClick={() => openHelp("glossary")}>
            <CircleHelp size={14} aria-hidden /> Как здесь всё устроено
          </button>
        )}
      </div>
      {notifyOpen && (
        <NotifyDialog
          scope="star"
          targetId={detail.id}
          place={`«${detail.name}»`}
          rooms={placeNouns(detail.kind).manyGen}
          inherited={STAR_DEFAULT}
          onClose={() => setNotifyOpen(false)}
        />
      )}
    </div>
  );
}

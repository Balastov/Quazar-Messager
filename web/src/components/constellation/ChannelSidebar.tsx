import UnreadBadge from "../chat/UnreadBadge";
import { openHelp } from "../../help/store";
import { useState } from "react";
import { ListTodo, Telescope } from "lucide-react";
import type { ChannelKind, StarChannel, StarDetail } from "../../api/stars";
import { useDoorsStore } from "../../store/doors";
import { sortChannels, useStarsStore } from "../../store/stars";
import { IconContacts, IconGear, IconPlanet, IconSatellite, IconSovietStar } from "../icons";
import { usePresenceStore } from "../../store/presence";
import { useVoiceStore } from "../../store/voice";
import { ActiveTime, activeSince } from "./ActiveTime";
import { apiError, can, channelLimit, countsTowardLimit, HIDDEN_PEOPLE_HINT, initials, KIND_LABEL, latestPass, passUntil, presenceName, ROLE_LABEL, splitHidden } from "./rules";
import { starsApi } from "../../api/stars";
import { VoiceBar } from "./VoiceBar";
import { placeNouns, roomWords } from "./words";
import { currentBooking, doorSign, hhmm, useBookings } from "./work";
import NotifyDialog from "../NotifyDialog";
import { channelLevel, starLevel, STAR_DEFAULT, useNotifyStore } from "../../notifications/levels";
import s from "./Constellation.module.css";
import { compareNames } from "../../utils/profile";
import { useUiStore } from "../../store/ui";
import { groupByFloor } from "./office";

interface Props {
  detail: StarDetail;
  activeChannelId: string | null;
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

export default function ChannelSidebar({
  detail,
  activeChannelId,
  onOpenChannel,
  onAddChannel,
  onAddRoom,
  onEditChannel,
  onOpenSettings,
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

  const row = (c: StarChannel, kind: ChannelKind) => {
    const count = unread[c.id]?.count ?? 0;
    const mentionCount = unread[c.id]?.mentions ?? 0;
    const quiet = channelLevel(notifySettings, detail.id, c.id, Date.now(), kind === "planet") === "none";
    const everyone = kind === "planet" ? detail.voice?.[c.id] ?? [] : [];
    const { shown, hidden } = splitHidden(everyone);
    const inside = [...shown].sort((a, b) => compareNames(presenceName(detail, a), presenceName(detail, b)));
    const pass = passUntil(detail, c.id);
    const busy = kind === "planet" ? currentBooking(bookings, c.id, now) : null;
    const sign = kind === "planet" ? doorSign(c, now) : null;
    return (
      <div key={c.id}>
        <button
          type="button"
          className={c.id === activeChannelId && !mapActive && !filesActive && !tasksActive ? s.channelActive : s.channel}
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
            // Временная Планета — зеркальная иконка: видно сразу, что она не постоянная и в лимит не входит.
            <IconPlanet className={c.temporary ? s.planetTemporary : undefined} />
          )}
          <span className={`${s.channelName} ${count ? s.channelUnread : ""}`}>
            {c.room_kind === "lobby" ? "🛋 " : ""}
            {c.name}
            {c.room_kind !== "lobby" && (c.access === "invite" || c.access === "gathering") ? " 🔒" : ""}
            {c.room_kind !== "lobby" && c.access === "personal" ? " 🔑" : ""}
            {c.listen_only ? " 🎧" : ""}
            {c.slow_mode_sec ? " 🐢" : ""}
            {c.announcement ? " 📢" : ""}
            {c.shared_from || c.shared_with?.length ? " 🔗" : ""}
            {quiet ? " 🔕" : ""}
            {sign ? ` ${sign.icon}` : ""}
            {busy ? " 📅" : ""}
            {pass ? " 🎟" : ""}
          </span>
          {kind === "planet" && (
            <span className={s.channelHint}>
              {everyone.length ? (
                <>
                  <ActiveTime since={activeSince(detail, c.id)} /> {everyone.length}/{c.capacity}
                </>
              ) : (
                `до ${c.capacity}`
              )}
            </span>
          )}
          <UnreadBadge count={count} mentions={mentionCount} quiet={quiet} />
        </button>
        {everyone.length > 0 && (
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
                  {p.visitor && <span title="Гость по ссылке, не участник Звезды">🎟</span>}
                  {p.is_host && c.access === "invite" && c.room_kind !== "lobby" && (
                    <span title="Главный в комнате: впускает и зовёт">👑</span>
                  )}
                  {p.server_muted && <span title="Микрофон выключил модератор">🔇</span>}
                  {p.screen_sharing && <span title="Показывает экран">🖥</span>}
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
      const shown = open ? onFloor : onFloor.filter((c) => c.id === activeChannelId && !mapActive && !filesActive && !tasksActive);
      return (
        <div key={floor.id} className={s.floor}>
          <div className={s.floorHeader}>
            {single ? (
              <span className={s.floorTitle}>
                <span className={s.floorName}>{floor.access === "none" ? "🔒 " : ""}{floor.name}</span>
              </span>
            ) : (
              <button
                type="button"
                className={s.floorToggle}
                onClick={() => toggleFloor(floor.id)}
                aria-expanded={open}
                title={open ? "Свернуть этаж" : "Развернуть этаж"}
              >
                <span className={open ? `${s.floorChevron} ${s.floorChevronOpen}` : s.floorChevron} aria-hidden>
                  ›
                </span>
                <span className={s.floorName}>{floor.access === "none" ? "🔒 " : ""}{floor.name}</span>
                {!open && unreadCount > 0 && <span className={s.floorUnread} aria-label="Есть непрочитанные" />}
              </button>
            )}
            <span className={s.floorMeta} title={people ? `В комнатах этажа: ${people}` : undefined}>
              {people > 0 ? `👤 ${people}` : onFloor.length}
            </span>
            {manage && onAddRoom && (
              <button
                type="button"
                className={s.floorAdd}
                onClick={() => onAddRoom(floor.id)}
                title={`Добавить комнату: ${floor.name}`}
                aria-label={`Добавить комнату: ${floor.name}`}
              >
                +
              </button>
            )}
          </div>
          {shown.map((c) => row(c, "planet"))}
          {open && onFloor.length === 0 && <div className={s.floorEmpty}>Комнат нет</div>}
        </div>
      );
    });
  };

  const section = (kind: ChannelKind, title: string) => {
    const list = channels.filter((c) => c.kind === kind);
    const limit = channelLimit(detail, kind);
    const used = list.filter(countsTowardLimit).length;
    const full = limit !== null && used >= limit;
    return (
      <>
        <div className={s.section} data-tour={`star-section-${kind}`}>
          <span>
            {title}
            {limit !== null ? ` · ${used}/${limit}` : ""}
          </span>
          {manage && (
            <button
              type="button"
              className={s.sectionAdd}
              onClick={() => onAddChannel(kind)}
              disabled={full}
              title={
                full
                  ? `В игровой Звезде не больше ${limit}`
                  : kind === "satellite"
                    ? "Добавить Спутник"
                    : `Добавить ${placeNouns(detail.kind).acc}`
              }
              aria-label={kind === "satellite" ? "Добавить Спутник" : `Добавить ${placeNouns(detail.kind).acc}`}
            >
              +
            </button>
          )}
        </div>
        {kind === "planet" && detail.kind === "work" ? floorList(list) : list.map((c) => row(c, kind))}
        {list.length === 0 && !(kind === "planet" && detail.kind === "work" && detail.floors.length > 0) && (
          <div className={s.channelHint} style={{ padding: "6px 10px" }}>
            {kind === "satellite" ? "Спутников нет" : `${placeNouns(detail.kind).manyGen} нет`}
          </div>
        )}
        {kind === "planet" && detail.kind === "gaming" && (
          <button
            type="button"
            className={s.channel}
            data-tour="star-temp"
            title="Своя Планета на время: исчезнет, когда все уйдут. В лимит Планет не входит."
            onClick={() =>
              void starsApi
                .temporaryPlanet(detail.id)
                .then((planet) => useDoorsStore.getState().enterRoom(detail, planet))
                .catch((err) => setTempError(apiError(err)))
            }
          >
            <span aria-hidden>＋</span>
            <span className={s.channelName}>Временная Планета</span>
          </button>
        )}
        {kind === "planet" && tempError && (
          <div className={s.error} style={{ padding: "4px 10px" }}>
            {tempError}
          </div>
        )}
      </>
    );
  };

  return (
    <div className={s.sidebar}>
      <div className={s.sidebarHeader}>
        <div className={s.starTitle} data-tour="star-header">
          <span className={s.starName} title={detail.name}>{detail.name}</span>
          <span className={s.starMeta}>
            {visitor
              ? `${ROLE_LABEL.visitor}${visitorUntil ? ` до ${visitorUntil}` : ""}`
              : `${KIND_LABEL[detail.kind]} · ${detail.member_count} уч. · ${ROLE_LABEL[detail.my_role]}`}
          </span>
        </div>
        {!visitor && (<>
        <button
          type="button"
          className={`${s.iconBtn} ${s.membersBtn} ${membersOpen ? s.membersBtnActive : ""}`}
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
          className={s.iconBtn}
          onClick={() => setNotifyOpen(true)}
          aria-label="Уведомления Звезды"
          data-tour="star-notify"
          title="Уведомления Звезды"
        >
          {starQuiet ? "🔕" : "🔔"}
        </button>
        <button
          type="button"
          className={s.iconBtn}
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
            {section("satellite", "Спутники")}
            {onOpenStargazer && (
              <button type="button" className={stargazerActive ? s.channelActive : s.channel}
                aria-current={stargazerActive ? "page" : undefined} onClick={onOpenStargazer}>
                <span className={s.aiIcon} aria-hidden><IconSovietStar size={17} /><sup>AI</sup></span>
                <span className={s.channelName}>Звездочёт</span>
              </button>
            )}
            {onOpenTelescope && (
              <button type="button" className={telescopeActive ? s.channelActive : s.channel}
                aria-current={telescopeActive ? "page" : undefined} onClick={onOpenTelescope}>
                <span className={s.aiIcon} aria-hidden><Telescope size={17} /><sup>AI</sup></span>
                <span className={s.channelName}>Телескоп</span>
              </button>
            )}
            <button
              type="button"
              className={filesActive ? s.channelActive : s.channel}
              style={{ marginTop: 10 }}
              data-tour="star-files"
              onClick={onOpenFiles}
            >
              <span aria-hidden>📁</span>
              <span className={s.channelName}>Файлы</span>
            </button>
            {onOpenTasks && (
              <button type="button" className={tasksActive ? s.channelActive : s.channel}
                aria-current={tasksActive ? "page" : undefined} onClick={onOpenTasks}>
                <ListTodo size={17} aria-hidden />
                <span className={s.channelName}>Задачи</span>
              </button>
            )}
          </>
        )}
        {detail.kind === "work" && onOpenMap && (
          <button
            type="button"
            className={mapActive ? s.channelActive : s.channel}
            data-tour="star-map"
            onClick={onOpenMap}
          >
            <span aria-hidden>🗺</span>
            <span className={s.channelName}>Карта офиса</span>
            <span className={s.channelHint}>
              {detail.floors.length > 1 ? `${detail.floors.length} эт.` : ""}
            </span>
          </button>
        )}
        {section("planet", detail.kind === "work" ? "Комнаты" : "Планеты")}
      </div>
      <div className={s.sidebarFooter} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <VoiceBar />
        {can(detail, "invite") && (
          <button
            type="button"
            className={`${s.secondary} ${s.wide}`}
            data-tour="star-invite"
            onClick={() => onOpenSettings("invites")}
          >
            Пригласить людей
          </button>
        )}
        {detail.kind === "work" && (
          <button type="button" className={s.helpLink} onClick={() => openHelp("glossary")}>
            ? Справка: как здесь всё устроено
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

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import HelpButton from "../../help/HelpButton";
import { openHelp } from "../../help/store";
import { Armchair, CalendarDays, CircleDot, CircleHelp, Crown, DoorOpen, EyeOff, FileText, Hand, Headphones, KeyRound, Lock, MessageCircle, Monitor, MoreVertical, Music2, Pause, Settings, Square, Ticket, Volume2 } from "lucide-react";
import { usePhoneLayout } from "../../navigation/usePhoneLayout";
import MessageMenu, { type MenuAction } from "../messages/MessageMenu";
import { starsApi, type StarChannel, type StarDetail } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { useCallStore } from "../../store/call";
import { useDoorsStore } from "../../store/doors";
import { canShareScreen, useVoiceStore, type VoicePeer } from "../../store/voice";
import UserAvatar from "../UserAvatar";
import ProfileLink from "../profile/ProfileLink";
import { IconBack, IconGear, IconPlanet, IconStarCamera, IconStarCameraOff, IconStarMic, IconStarMicOff, IconScreenShare, IconScreenStop, IconStarAudioSettings, IconStarHeadphones, IconStarHeadphonesOff, IconStarInvite, IconStarVolume, IconPlayerPause, IconPlayerPlay } from "../icons";
import { ActiveTime, activeSince } from "./ActiveTime";
import Dialog from "./Dialog";
import AudioDevices from "../AudioDevices";
import RoomActivities, { RoomToolsDock } from "./RoomActivities";
import { roomSharers } from "./roomScreens";
import ScreenShareDialog from "../ScreenShareDialog";
import { Soundboard, VoiceKeysSettings } from "./VoicePanels";
import { actionKey, comboLabel, keyLabel } from "../../voice/keys";
import { apiError, can, HIDDEN_PEOPLE_HINT, MAX_CAMERAS, outranks, passUntil, presenceAvatar, presenceName, ROOM_LABEL, roomDoor, screenLimit, splitHidden } from "./rules";
import { placeNouns, roomWords } from "./words";
import RoomTools from "./RoomTools";
import RoomCalendar from "./RoomCalendar";
import { bookable, useRoomCalendar } from "./calendar";
import RoomChat from "./RoomChat";
import RoomRecapsDialog from "./RoomRecapsDialog";
import PeerVideo from "./PeerVideo";
import ChatResizer from "./ChatResizer";
import { savedChatWidth, saveChatWidth } from "./roomChatWidth";
import UnreadBadge from "../chat/UnreadBadge";
import { hasRoomChat, roleRank, useStarsStore } from "../../store/stars";
import { useRecordingStore } from "../../store/recording";
import { RecordingClock } from "./RecordingAlert";
import { canRecordMeetings } from "../../voice/meetingRecorder";
import w from "./Work.module.css";
import { confirmKnock } from "./work";
import QuietMarks from "./QuietMarks";
import Mark from "./Mark";
import HandMark from "./HandMark";
import { RoomPeople, type OrbitPerson } from "./RoomOrbit";
import o from "./RoomOrbit.module.css";
import s from "./Constellation.module.css";
import { usePresence, usePresenceText } from "../../store/presence";
import { presenceTone } from "../../utils/presence";
import { compareNames, compareUsers, displayName } from "../../utils/profile";
import { MEMBERS_COLLAPSED, useLayoutStore } from "../../store/layout";
import NoiseControls from "../NoiseControls";

interface Props {
  detail: StarDetail;
  channel: StarChannel;
  onBack?: () => void;
  onEdit: () => void;
  /** Панель поверх правого края комнаты (на ПК — «Участники»): кнопки внизу при этом не сдвигаются. */
  aside?: ReactNode;
}

export default function PlanetView({ detail, channel, onBack, onEdit, aside }: Props) {
  const myId = useAuthStore((st) => st.user?.id);
  const voice = useVoiceStore();
  const callPhase = useCallStore((st) => st.phase);
  const [modError, setModError] = useState<string | null>(null);
  const [recapsOpen, setRecapsOpen] = useState(false);
  // Телефон: справка, итоги и настройки — в «⋮», чтобы название комнаты не обрезалось.
  const phone = usePhoneLayout();
  const [moreAt, setMoreAt] = useState<{ x: number; y: number } | null>(null);
  // Развёрнутое видео с камеры: чьё (null — все в сетке).
  const [bigCamera, setBigCamera] = useState<string | null>(null);
  const myKnock = useDoorsStore((st) => st.myKnock);
  const allKnocks = useDoorsStore((st) => st.knocks);
  const doors = useDoorsStore.getState();

  const here = voice.channelId === channel.id && voice.status !== "idle";
  const presence = detail.voice?.[channel.id] ?? [];
  const capacity = channel.capacity ?? 10;
  const iAmInside = presence.some((p) => p.user_id === myId);
  const full = presence.length >= capacity && !iAmInside;
  const inCall = callPhase !== "idle" && callPhase !== "ended";
  const room = channel.room_kind ? ROOM_LABEL[channel.room_kind] : null;
  // Дверь: «По приглашениям» (главный — первый вошедший) или личный кабинет.
  const door = roomDoor(detail, channel, myId);
  const closed = door.kind !== "open";
  const personal = door.kind === "personal";
  const listenOnly = !!channel.listen_only;
  const words = roomWords(detail.kind, channel.name);
  const nouns = placeNouns(detail.kind);
  const mustKnock = !door.entersFreely && !iAmInside;
  const myKnockHere = myKnock?.channelId === channel.id ? myKnock : null;
  const knocksHere = Object.values(allKnocks).filter((k) => k.knock.channel_id === channel.id);
  const iAmHost = door.kind === "invite" && door.hostId === myId;
  const chatAvailable = hasRoomChat(channel);
  const recapAvailable = chatAvailable && detail.kind === "work" && detail.my_role !== "visitor"
    && (!closed || iAmInside || door.canAnswer || !!detail.room_passes?.[channel.id]
      || (door.kind === "gathering" && door.entersFreely));
  const chatOpen = useStarsStore((st) => st.roomChatOpen) && chatAvailable;
  const setChatOpen = useStarsStore((st) => st.setRoomChatOpen);
  // Календарь броней — на месте самой Комнаты; разговор при этом продолжается.
  const calendarAvailable = detail.kind === "work" && detail.my_role !== "visitor" && bookable(channel);
  const calendarOpen = useRoomCalendar((st) => st.room === channel.id) && calendarAvailable;
  const toggleCalendar = () => (calendarOpen ? useRoomCalendar.getState().close() : useRoomCalendar.getState().open(channel.id));
  useEffect(() => () => {
    // Ушли из Комнаты — вернёмся в неё, а не в календарь. Комнату в самом календаре сменили — он остаётся.
    if (useRoomCalendar.getState().room === channel.id) useRoomCalendar.getState().close();
  }, [channel.id]);
  const chatUnread = useStarsStore((st) => st.unread[channel.id]);
  // Ширина чата на компьютере: тянут за левый край; null — по умолчанию из вёрстки.
  const [chatWidth, setChatWidth] = useState<number | null>(savedChatWidth);
  const rail = useLayoutStore((st) => st.membersWidth === MEMBERS_COLLAPSED) && !!aside && chatOpen;
  const layoutRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLElement>(null);

  const member = (userId: string) => detail.members.find((m) => m.user.id === userId);
  const userName = (userId: string, fallback?: string | null) =>
    displayName(member(userId)?.user) ?? (fallback?.trim() || "Участник");
  const hiddenPeople = splitHidden(presence).hidden;
  const sortedPresence = [...splitHidden(presence).shown].sort((a, b) =>
    compareNames(presenceName(detail, a), presenceName(detail, b))
  );
  const pass = passUntil(detail, channel.id);
  const cabinetOwnerName = personal
    ? (displayName(member(channel.cabinet_owner_id ?? "")?.user) ?? "без хозяина")
    : "";
  /** «главный» в комнате по приглашениям, «хозяин» — в своём кабинете. */
  const badge = (userId: string) =>
    door.kind === "invite" && userId === door.hostId
      ? "главный"
      : personal && userId === channel.cabinet_owner_id
        ? "хозяин кабинета"
        : null;
  const serverMuted = (userId: string) =>
    presence.find((p) => p.user_id === userId)?.server_muted ?? false;
  const sharing = presence.filter((p) => p.screen_sharing);
  const sharers = roomSharers(detail, channel, myId, (action) => void moderate(action));
  const canModerate = (userId: string) => {
    // Гостя по ссылке выключает и выводит модератор или главный в комнате.
    if (userId.startsWith("guest-")) return can(detail, "voice_moderate") || door.hostId === myId;
    const role = member(userId)?.role;
    return userId !== myId && !!role && can(detail, "voice_moderate") && outranks(detail.my_role, role);
  };

  const moderate = async (fn: () => Promise<unknown>) => {
    setModError(null);
    try {
      await fn();
    } catch (err) {
      setModError(apiError(err));
    }
  };

  const moreActions: MenuAction[] = [
    ...(calendarAvailable ? [{ icon: <CalendarDays size={18} />, label: calendarOpen ? "Вернуться в Комнату" : "Календарь броней", onClick: toggleCalendar }] : []),
    ...(detail.kind === "work" ? [{ icon: <CircleHelp size={18} />, label: "Справка: что есть в комнате", onClick: () => openHelp("in-room") }] : []),
    ...(recapAvailable && !chatOpen ? [{ icon: <FileText size={18} />, label: "Подвести итоги", onClick: () => setRecapsOpen(true) }] : []),
    ...(can(detail, "manage_channels") ? [{ icon: <Settings size={18} />, label: `Изменить ${nouns.acc}`, onClick: onEdit }] : []),
  ];

  const chatButton = chatAvailable && !chatOpen && (
    <button
      type="button"
      className={`${s.iconBtn} ${w.roomChatToggle}`}
      onClick={() => setChatOpen(true)}
      aria-label="Открыть чат"
      title="Чат"
    >
      <MessageCircle size={17} />
      <UnreadBadge count={chatUnread?.count ?? 0} mentions={chatUnread?.mentions ?? 0} className={w.roomChatBadge} />
    </button>
  );

  const header = (
    <div className={`${s.channelHeader} ${w.roomHeader} ${aside && !chatOpen ? w.roomHeaderAside : ""}`}>
      {onBack && (
        <button type="button" className={s.iconBtn} onClick={onBack} aria-label="Назад">
          <IconBack />
        </button>
      )}
      <IconPlanet />
      <div className={`${s.channelTitle} ${w.roomHeaderTitle}`}>
        <span className={s.channelTitleName}>{channel.name}</span>
        <span className={s.channelTitleSub}>
          {personal
            ? <><Mark icon={KeyRound} size={12} /> {`кабинет ${cabinetOwnerName} · `}</>
            : door.kind === "gathering"
              ? <><Mark icon={Lock} size={12} /> для участников сбора · </>
              : closed
                ? <><Mark icon={Lock} size={12} /> по приглашениям · </>
                : `${nouns.one} · `}
          {listenOnly ? <><Mark icon={Headphones} size={12} /> только слушать · </> : null}
          {presence.some((p) => p.recording)
            ? presence.some((p) => p.recording && p.recording_paused_at) ? <><Mark icon={Pause} size={12} /> запись на паузе · </> : <><span className={s.recordingDot} aria-hidden /> идёт запись · </>
            : null}
          {room && room !== channel.name ? `${room} · ` : ""}
          {presence.length} из {capacity}
          {activeSince(detail, channel.id) && (
            <>
              {" · "}
              <ActiveTime since={activeSince(detail, channel.id)} />
            </>
          )}
        </span>
      </div>
      {phone ? (
        <>
          {chatButton}
          {moreActions.length > 0 && (
            <button type="button" className={s.iconBtn} aria-label="Ещё" title="Ещё"
              aria-haspopup="menu" onClick={(e) => setMoreAt({ x: e.clientX, y: e.clientY })}>
              <MoreVertical size={18} />
            </button>
          )}
          {moreAt && <MessageMenu at={moreAt} reaction={null} actions={moreActions} onClose={() => setMoreAt(null)} />}
        </>
      ) : (
        <div className={w.roomHeaderTools}>
          {calendarAvailable && <button type="button" className={s.iconBtn} onClick={toggleCalendar}
            aria-pressed={calendarOpen} aria-label="Календарь броней" title={calendarOpen ? "Вернуться в Комнату" : "Календарь броней"}>
            <CalendarDays size={17} />
          </button>}
          {detail.kind === "work" && <HelpButton article="in-room" className={s.iconBtn} label="Справка: что есть в комнате" />}
          {recapAvailable && !chatOpen && <button type="button" className={s.iconBtn}
            onClick={() => setRecapsOpen(true)} aria-label="Подвести итоги" title="Подвести итоги">
            <FileText size={17} />
          </button>}
          {chatButton}
          {can(detail, "manage_channels") && (
            <button
              type="button"
              className={s.iconBtn}
              onClick={onEdit}
              aria-label={`Изменить ${nouns.acc}`}
              title={`Изменить ${nouns.acc}`}
            >
              <IconGear />
            </button>
          )}
        </div>
      )}
    </div>
  );

  /** Комната слева, её чат справа (на телефоне — чат вместо комнаты). */
  const withChat = (room: ReactNode, footer?: ReactNode) => (
    <>
      <div ref={layoutRef} className={`${w.roomLayout} ${chatOpen ? w.roomLayoutChat : ""} ${rail ? w.roomLayoutRail : ""}`}>
        <div className={w.roomMain}>{room}</div>
        {chatOpen && (
          <aside ref={chatRef} className={w.roomChat} aria-label="Чат"
            style={chatWidth ? ({ "--room-chat-width": `${chatWidth}px` } as CSSProperties) : undefined}>
            <ChatResizer layout={layoutRef} panel={chatRef} width={chatWidth} onChange={setChatWidth}
              onCommit={(width) => { setChatWidth(width); saveChatWidth(width); }}
              onReset={() => { setChatWidth(null); saveChatWidth(null); }} />
            <RoomChat key={channel.id} detail={detail} channel={channel} inside={iAmInside} onClose={() => setChatOpen(false)}
              onOpenRecaps={recapAvailable ? () => setRecapsOpen(true) : undefined} />
          </aside>
        )}
        {aside && <div className={w.roomAside}>{aside}</div>}
      </div>
      {footer}
      {recapAvailable && recapsOpen && <RoomRecapsDialog key={channel.id} detail={detail} room={channel} onClose={() => setRecapsOpen(false)} />}
    </>
  );

  const calendar = calendarOpen && <RoomCalendar detail={detail} channel={channel} />;

  if (!here && calendar) return withChat(<>{header}{calendar}</>);

  if (!here) {
    return withChat(
      <>
        {header}
        <div className={s.planet}>
          <div className={s.planetIcon}>
            <IconPlanet size={44} />
          </div>
          <div className={s.planetName}>{channel.name}</div>
          <div>
            {presence.length ? (
              <>
                Сейчас здесь {presence.length} из {capacity}
                {activeSince(detail, channel.id) && (
                  <>
                    {" · идёт "}
                    <ActiveTime since={activeSince(detail, channel.id)} />
                  </>
                )}
              </>
            ) : (
              `Пока никого · до ${capacity} человек`
            )}
          </div>
          {hiddenPeople > 0 && <p className={s.hint}><Mark icon={EyeOff} /> {HIDDEN_PEOPLE_HINT}.</p>}
          {sortedPresence.length > 0 && (
            <div className={s.list} style={{ width: "100%" }}>
              {sortedPresence.map((p) => {
                return (
                  <div key={p.user_id} className={s.listItem}>
                    <ProfileLink userId={p.guest_name || p.user_id.startsWith("guest-") ? null : p.user_id} starId={detail.id}
                      hint={{ display_name: presenceName(detail, p), avatar_url: presenceAvatar(detail, p) }}>
                      <UserAvatar
                        username={presenceName(detail, p)}
                        avatarUrl={presenceAvatar(detail, p)}
                        size="sm"
                      />
                    </ProfileLink>
                    <div className={s.listMain}>
                      <span className={s.listTitle}>
                        <ProfileLink userId={p.guest_name || p.user_id.startsWith("guest-") ? null : p.user_id} starId={detail.id}
                          hint={{ display_name: presenceName(detail, p), avatar_url: presenceAvatar(detail, p) }}>
                          {presenceName(detail, p)}
                        </ProfileLink>
                        {" "}
                        {p.hand && <><HandMark size={18} />{" "}</>}
                        <QuietMarks of={p} />
                      </span>
                      {p.visitor && <span className={s.listSub}><Mark icon={Ticket} size={12} /> гость по ссылке</span>}
                      {badge(p.user_id) && <span className={s.listSub}>{personal ? <Mark icon={KeyRound} size={12} /> : <Mark icon={Crown} size={12} />} {badge(p.user_id)}</span>}
                      {p.server_muted && (
                        <span className={`${s.listSub} ${s.voicePeerMuted}`}>
                          микрофон выключил модератор
                        </span>
                      )}
                      {p.screen_sharing && <span className={s.listSub}><Mark icon={Monitor} size={12} /> показывает экран</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <RoomTools key={channel.id} detail={detail} channel={channel} />
          {voice.error && <div className={s.error}>{voice.error}</div>}
          {inCall && <p className={s.hint}>Сначала завершите личный звонок.</p>}
          {listenOnly && (
            <p className={s.hint}>
              <Mark icon={Headphones} /> Только слушать: микрофон здесь не включается — браузер его даже не запросит.
              Показывать экран можно.
            </p>
          )}
          {personal && channel.cabinet_owner_id !== myId && (
            <p className={s.hint}>
              <Mark icon={KeyRound} /> Личный кабинет {cabinetOwnerName}: постучитесь — впустить может хозяин кабинета,
              админ или владелец Звезды. Или попросите кого-то из них позвать вас.
            </p>
          )}
          {door.kind === "gathering" && mustKnock && (
            <p className={s.hint}>
              <Mark icon={Lock} /> Без стука сюда входят только записавшиеся на сбор и его организаторы. Постучитесь —
              организатор впустит вас, отправит в зал ожидания или откажет. Или попросите позвать вас.
            </p>
          )}
          {door.kind === "invite" && mustKnock && (
            <p className={s.hint}>
              <Mark icon={Lock} /> {nouns.one} по приглашениям, внутри уже есть люди: постучитесь — главный{" "}
              {nouns.inside} впустит вас, отправит в зал ожидания или откажет. Или попросите
              позвать вас.
            </p>
          )}
          {door.kind === "invite" && !mustKnock && presence.length === 0 && detail.my_role !== "visitor" && (
            <p className={s.hint}>
              <Mark icon={Lock} /> {nouns.one} по приглашениям. Сейчас пусто — заходите, и вы станете в ней главным:
              будете впускать тех, кто стучится, и звать людей.
            </p>
          )}
          {pass && (
            <p className={s.hint}>
              <Mark icon={Ticket} /> Вас пригласили гостевой ссылкой: входите без стука, пока она действует — до {pass}.
            </p>
          )}
          {mustKnock && myKnockHere ? (
            <>
              <div className={s.hint}>
                {myKnockHere.status === "pending"
                  ? <><Mark icon={DoorOpen} /> Вы постучались — ждём ответа…</>
                  : <><Mark icon={Armchair} /> Вы в зале ожидания — вас впустят, когда смогут</>}
              </div>
              <button type="button" className={s.secondary} onClick={() => void doors.cancelKnock()}>
                {myKnockHere.status === "pending" ? "Отменить стук" : "Больше не ждать"}
              </button>
            </>
          ) : mustKnock || voice.locked?.channelId === channel.id ? (
            <button
              type="button"
              className={s.primary}
              disabled={full || inCall}
              onClick={() => {
                if (confirmKnock(channel)) void doors.knock(detail.id, channel.id, channel.name);
              }}
            >
              {full ? words.full : "Постучаться"}
            </button>
          ) : (
            <button
              type="button"
              className={s.primary}
              disabled={full || inCall || voice.status === "connecting"}
              onClick={() => void voice.join(detail.id, channel.id)}
            >
              {full
                ? words.full
                : voice.status === "connecting" && voice.channelId === channel.id
                  ? words.entering
                  : words.enter}
            </button>
          )}
        </div>
      </>
    );
  }

  const statusText =
    voice.status === "connecting"
      ? words.entering
      : voice.status === "reconnecting"
        ? "Связь прерывается — восстанавливаем…"
        : null;

  const peerState = (peer: VoicePeer) => {
    if (listenOnly) return { text: peer.speaking ? "звук экрана" : "слушает", muted: false };
    if (serverMuted(peer.userId)) return { text: "микрофон выключил модератор", muted: true };
    if (!peer.micOn) return { text: "микрофон выключен", muted: true };
    if (peer.speaking) return { text: "говорит", muted: false };
    return { text: "на связи", muted: false };
  };

  const peers = [...voice.peers].sort((a, b) =>
    compareNames(userName(a.userId, a.name), userName(b.userId, b.name)));
  const peerCard = (peer: VoicePeer) => {
    const m = member(peer.userId);
    const state = peerState(peer);
    const camera = voice.cameras.find((c) => c.userId === peer.userId);
    const big = !!camera && bigCamera === peer.userId;
    const speaking = peer.speaking && peer.micOn;
    const presenceOf = presence.find((p) => p.user_id === peer.userId);
    // Своя рука — сразу по нажатию, чужая — как показывает сервер.
    const hand = peer.isLocal ? voice.handUp : !!presenceOf?.hand;
    return (
      <div key={peer.userId}
        className={`${s.voicePeer} ${camera ? s.voicePeerVideo : ""} ${big ? s.voicePeerBig : ""}`}>
        {camera ? (
          // Карточка с камерой — видео; нажатие разворачивает его на всю ширину и обратно.
          <button type="button" className={`${s.peerVideo} ${speaking ? s.peerVideoSpeaking : ""}`}
            onClick={() => setBigCamera(big ? null : peer.userId)}
            aria-label={big ? "Свернуть видео" : `Развернуть видео: ${displayName(m?.user) ?? peer.name}`}
            title={big ? "Свернуть" : "Развернуть"}>
            <PeerVideo track={camera.track} mirror={camera.isLocal} className={s.peerVideoEl} />
            {hand && <span className={s.peerVideoHand}><HandMark size={32} /></span>}
          </button>
        ) : (
          <div className={`${s.voiceAvatar} ${speaking ? s.voiceAvatarSpeaking : ""}`}>
            <ProfileLink userId={m ? peer.userId : null} starId={detail.id} hint={m?.user}>
              <UserAvatar
                username={displayName(m?.user) ?? peer.name}
                avatarUrl={m?.user.avatar_url ?? presenceOf?.avatar_url ?? null}
                size="lg"
              />
            </ProfileLink>
            {hand && <HandMark size={28} corner />}
          </div>
        )}
        <span className={s.voicePeerName}>
          <ProfileLink userId={m ? peer.userId : null} starId={detail.id} hint={m?.user}>
            {displayName(m?.user) ?? peer.name}
          </ProfileLink>
          {peer.isLocal ? " (вы)" : ""}
        </span>
        <span className={`${s.voicePeerState} ${state.muted ? s.voicePeerMuted : ""}`}>
          {state.text}
        </span>
        {presenceOf?.sound_off && (
          <span className={`${s.voicePeerState} ${s.voicePeerMuted}`}>динамики выключены</span>
        )}
        {badge(peer.userId) && <span className={s.voicePeerState}>{badge(peer.userId)}</span>}
        {sharing.some((p) => p.user_id === peer.userId) && <span className={s.voicePeerState}><Mark icon={Monitor} size={12} /> показывает экран</span>}
        {!peer.isLocal && <PeerVolume userId={peer.userId} name={displayName(m?.user) ?? peer.name} />}
        {iAmHost && !peer.isLocal && !peer.userId.startsWith("guest-") && (
          <button
            type="button"
            className={`${s.secondary} ${s.small}`}
            onClick={() => {
              const name = displayName(m?.user) ?? peer.name;
              if (window.confirm(`Сделать ${name} главным ${nouns.inside}? Впускать и звать будет он.`)) {
                void moderate(() => starsApi.makeHost(detail.id, channel.id, peer.userId));
              }
            }}
          >
            <Mark icon={Crown} /> Сделать главным
          </button>
        )}
        {canModerate(peer.userId) && (
          <div className={s.row} style={{ justifyContent: "center" }}>
            {!listenOnly && (
              <button
                type="button"
                className={`${s.secondary} ${s.small}`}
                onClick={() =>
                  void moderate(() =>
                    starsApi.voiceMute(detail.id, channel.id, peer.userId, !serverMuted(peer.userId))
                  )
                }
              >
                {serverMuted(peer.userId) ? "Вернуть микрофон" : "Выключить микрофон"}
              </button>
            )}
            {!listenOnly && (presenceOf?.camera || presenceOf?.camera_blocked) && (
              <button
                type="button"
                className={`${s.secondary} ${s.small}`}
                onClick={() =>
                  void moderate(() =>
                    starsApi.blockCamera(detail.id, channel.id, peer.userId, !presenceOf?.camera_blocked)
                  )
                }
              >
                {presenceOf?.camera_blocked ? "Разрешить камеру" : "Выключить камеру"}
              </button>
            )}
            <button
              type="button"
              className={`${s.danger} ${s.small}`}
              onClick={() => {
                const name = displayName(m?.user) ?? peer.name;
                if (window.confirm(words.removeConfirm(name))) {
                  void moderate(() => starsApi.voiceRemove(detail.id, channel.id, peer.userId));
                }
              }}
            >
              Вывести
            </button>
          </div>
        )}
      </div>
    );
  };
  // Камеры и показ экрана важнее орбиты: с ними — карточки.
  const orbit = voice.cameras.length || sharers.length ? null
    : [...peers.filter((p) => p.isLocal), ...peers.filter((p) => !p.isLocal)].map((peer): OrbitPerson => {
      const user = member(peer.userId)?.user;
      const seen = presence.find((p) => p.user_id === peer.userId);
      const name = displayName(user) ?? peer.name;
      const state = peerState(peer);
      return {
        id: peer.userId, name, me: peer.isLocal, muted: state.muted, deaf: !!seen?.sound_off,
        face: <UserAvatar username={name} avatarUrl={user?.avatar_url ?? seen?.avatar_url ?? null} size="lg" className={o.avatar} />,
        // Подробность («выключил модератор») — в карточке: под аватаркой места мало.
        status: [badge(peer.userId), state.muted ? "без микрофона" : state.text].filter(Boolean).join(" · "),
        speaking: peer.speaking && peer.micOn, hand: peer.isLocal ? voice.handUp : !!seen?.hand,
      };
    });

  return withChat(
    <>
      {header}
      {calendar}
      <div className={s.voice} style={calendarOpen ? { display: "none" } : undefined}>
        {statusText && <div className={s.voiceStatus}>{statusText}</div>}
        {voice.needsAudioUnlock && (
          <button type="button" className={s.primary} onClick={() => void voice.unlockAudio()}>
            <Mark icon={Volume2} size={18} /> Нажмите, чтобы слышать собеседников
          </button>
        )}
        {voice.micUnavailable && voice.micError && (
          <div className={s.listItem} role="alert">
            <div className={s.listMain}>
              <span className={s.listTitle}>Вас не слышно: микрофон не включился</span>
              <span className={s.listSub}>{voice.micError}</span>
            </div>
            <button type="button" className={s.primary} onClick={() => void voice.retryMic()}>
              Включить микрофон
            </button>
          </div>
        )}
        {door.canAnswer && knocksHere.length > 0 && (
          <div className={s.list}>
            {knocksHere.map((k) => (
              <div key={k.knock.id} className={s.listItem}>
                <div className={s.listMain}>
                  <span className={s.listTitle}>
                    {k.knock.status === "pending" ? <><Mark icon={DoorOpen} size={16} /> Стучится</> : <><Mark icon={Armchair} size={16} /> Ждёт в зале ожидания</>}:{" "}
                    {k.user_name}
                  </span>
                </div>
                <button type="button" className={`${s.primary} ${s.small}`} onClick={() => void doors.answer(k.knock.id, "admit")}>
                  Впустить
                </button>
                {k.knock.status === "pending" && (
                  <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => void doors.answer(k.knock.id, "wait")}>
                    В зал ожидания
                  </button>
                )}
                <button type="button" className={`${s.danger} ${s.small}`} onClick={() => void doors.answer(k.knock.id, "deny")}>
                  Отказать
                </button>
              </div>
            ))}
          </div>
        )}
        {voice.serverMuted && (
          <p className={`${s.hint} ${s.warn}`}>
            Модератор выключил вам микрофон. Вы слышите всех, но вас пока не слышно.
          </p>
        )}
        {(
          <RoomActivities
            detail={detail}
            channel={channel}
            sharers={sharers}
            controls={<RoomControls detail={detail} channel={channel} />}
            miniControls={<RoomControls detail={detail} channel={channel} mini />}
          >
            <RoomPeople
              roomId={channel.id}
              people={orbit}
              card={(id) => peers.filter((p) => p.userId === id).map(peerCard)}
              cards={<div className={s.voiceGrid}>{peers.map(peerCard)}</div>}
            />
          </RoomActivities>
        )}
        {modError && <div className={s.error}>{modError}</div>}
      </div>
      <RoomToolsDock detail={detail} channel={channel} />
    </>,
    // Панель управления разговором — под комнатой и чатом: на телефоне видна и из чата.
    <RoomControls detail={detail} channel={channel} />
  );
}

/**
 * Панель Комнаты/Планеты внизу: микрофон, шумоподавление, звук, экран, устройства, «Позвать»
 * и «Покинуть Планету» / «Выйти из Комнаты». Та же панель стоит под картой офиса, пока вы в Комнате этой Звезды.
 * mini — для мини-формы поверх показа экрана: только микрофон, звук, «Позвать», «Выйти» и отметка о записи.
 */
export function RoomControls({ detail, channel, mini = false }: { detail: StarDetail; channel: StarChannel; mini?: boolean }) {
  const myId = useAuthStore((st) => st.user?.id);
  const voice = useVoiceStore();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [soundsOpen, setSoundsOpen] = useState(false);
  const [screenDialogOpen, setScreenDialogOpen] = useState(false);

  const presence = detail.voice?.[channel.id] ?? [];
  const door = roomDoor(detail, channel, myId);
  const canInvite = door.kind === "open" || door.canAnswer;
  // Посетитель по гостевой ссылке: говорит и слушает, но звать людей, показывать экран и
  // включать звуки могут только участники.
  const visitor = detail.my_role === "visitor";
  const words = roomWords(detail.kind, channel.name);
  const nouns = placeNouns(detail.kind);
  // Показывают другие: в рабочей Комнате — двое одновременно, на игровой Планете — один.
  const othersSharing = presence.filter((p) => p.screen_sharing && p.user_id !== myId);
  const slotsFull = othersSharing.length >= screenLimit(detail.kind);
  const othersNames = othersSharing.map((p) => presenceName(detail, p)).join(" и ");
  // Камеры: до 9 в комнате; модератор может выключить мою и не давать включить.
  const mine = presence.find((p) => p.user_id === myId);
  const cameraBlocked = !!mine?.camera_blocked;
  const camerasFull = !voice.cameraOn && presence.filter((p) => p.camera && p.user_id !== myId).length >= MAX_CAMERAS;
  // Запись встречи: в комнатах рабочих Звёзд, включают модераторы и главный в комнате.
  const recording = useRecordingStore();
  const [recordDialogOpen, setRecordDialogOpen] = useState(false);
  const recorderHere = presence.find((p) => p.recording);
  const myRecordingHere = recording.active?.channelId === channel.id;
  // Моя запись — сразу по нажатию, чужая — как показывает сервер.
  const recordingPaused = myRecordingHere ? !!recording.active?.paused : !!recorderHere?.recording_paused_at;
  const canRecord =
    detail.kind === "work" &&
    hasRoomChat(channel) &&
    !visitor &&
    (roleRank(detail.my_role) >= roleRank("moderator") || !!mine?.is_host) &&
    canRecordMeetings();

  const hands = presence.filter((p) => p.hand && p.user_id !== myId).map((p) => presenceName(detail, p));

  // Назначенные клавиши — в подсказках кнопок: «(Ctrl+Shift+D)».
  const keyHint = (action: "mic" | "deafen") => {
    const key = actionKey(voice.keys, action);
    return key ? ` (${comboLabel(key)})` : "";
  };
  // Порядок кнопок (решение 17.12): Микрофон, Выкл звук, Камера, Рука (26.12), Демонстрация, Настройки, Звуки, [запись], Пригласить, Выйти.
  // «Не слышать собеседников»: между микрофоном и камерой (в «Только слушать» — после значка).
  const deafenButton = (
    <ControlButton
      icon={voice.deafened ? <IconStarHeadphonesOff /> : <IconStarHeadphones />}
      tone={voice.deafened ? "off" : "default"}
      label={voice.deafened
        ? `Вы никого не слышите — включить звук собеседников${keyHint("deafen")}`
        : `Выключить звук собеседников и свой микрофон${keyHint("deafen")}`}
      pressed={voice.deafened}
      disabled={voice.status !== "connected"}
      onClick={() => void voice.toggleDeafen()}
    />
  );

  return (
    <>
      <div className={mini ? s.miniControls : s.voiceControls} role={mini ? "group" : "toolbar"} aria-label="Управление разговором">
        {(recorderHere || myRecordingHere) && (
          <div className={recordingPaused ? `${s.recordingBadge} ${s.recordingBadgePaused}` : s.recordingBadge} role="status">
            <span className={recordingPaused ? s.recordingPausedMark : s.recordingDot} aria-hidden />
            {recordingPaused ? "Запись на паузе" : "Идёт запись"}
            {recorderHere ? ` · ${recorderHere.user_id === myId ? "вы" : presenceName(detail, recorderHere)}` : ""}
            {(recorderHere?.recording_since || myRecordingHere) && (
              <>
                {" · "}
                <RecordingClock
                  since={recorderHere?.recording_since ?? recording.active!.startedAt}
                  pausedAt={recorderHere?.recording_paused_at}
                  pausedMs={recorderHere?.recording_paused_ms}
                />
              </>
            )}
          </div>
        )}
        {/* Поверх показа участников не видно — чьи руки подняты, пишем в самой форме. */}
        {mini && hands.length > 0 && (
          <span className={s.miniHands} role="status" title={`Рука поднята: ${hands.join(", ")}`}>
            <HandMark size={20} /> <span>{hands[0]}</span>{hands.length > 1 ? ` +${hands.length - 1}` : ""}
          </span>
        )}
        {recording.notice && (
          <div className={s.recordingNotice} role="alert">
            {recording.notice}
            <button type="button" className={s.secondary} onClick={recording.clearNotice}>
              Понятно
            </button>
          </div>
        )}
        {voice.listenOnly ? (
          <>
            <span className={s.listenOnlyBadge} title={`Микрофон ${nouns.inside} не используется`}>
              <Mark icon={Headphones} size={16} /> Только слушать
            </span>
            {deafenButton}
          </>
        ) : (
          <>
            <ControlButton
              icon={voice.micOn ? <IconStarMic /> : <IconStarMicOff />}
              tone={voice.micOn ? (voice.pttActive ? "on" : "default") : "off"}
              label={
                voice.serverMuted
                  ? "Микрофон выключен (модератор или тайм-аут)"
                  : voice.keys.ptt
                    ? `Рация: говорите, пока держите ${keyLabel(voice.keys.pttKey)}`
                  : voice.micUnavailable
                    ? "Включить микрофон"
                    : voice.micOn
                      ? `Выключить микрофон${keyHint("mic")}`
                      : `Включить микрофон${keyHint("mic")}`
              }
              pressed={voice.micOn}
              disabled={voice.serverMuted || voice.status !== "connected" || voice.keys.ptt}
              onClick={() => void (voice.micUnavailable ? voice.retryMic() : voice.toggleMic())}
            />
            {deafenButton}
            {!mini && <ControlButton
              icon={voice.cameraOn ? <IconStarCamera /> : <IconStarCameraOff />}
              tone={voice.cameraOn ? "on" : "default"}
              label={
                cameraBlocked
                  ? "Модератор выключил вам камеру"
                  : voice.cameraStarting
                    ? "Включаем камеру…"
                    : voice.cameraOn
                      ? "Выключить камеру"
                      : camerasFull
                        ? `Камер уже ${MAX_CAMERAS} — подождите, пока кто-то выключит свою`
                        : "Включить камеру"
              }
              pressed={voice.cameraOn}
              disabled={(cameraBlocked && !voice.cameraOn) || voice.cameraStarting || camerasFull || voice.status !== "connected"}
              onClick={() => void voice.toggleCamera()}
            />}
          </>
        )}
        <ControlButton
          icon={<Hand />}
          tone={voice.handUp ? "hand" : "default"}
          label={voice.handUp ? "Опустить руку (опустится сама, когда вы заговорите)" : "Поднять руку"}
          pressed={voice.handUp}
          disabled={voice.status !== "connected"}
          onClick={() => voice.setHand(!voice.handUp)}
        />
        {!mini && canShareScreen() && !visitor &&
          (voice.sharingScreen || presence.some((p) => p.screen_sharing && p.user_id === myId) ? (
            <ControlButton
              icon={<IconScreenStop />}
              tone="on"
              label={`Остановить показ экрана · смотрят ${Math.max(0, presence.length - 1)}`}
              pressed
              onClick={() => void voice.stopScreenShare()}
            />
          ) : (
            <ControlButton
              icon={<IconScreenShare />}
              label={
                slotsFull
                  ? othersSharing.length > 1
                    ? `Сейчас экраны показывают ${othersNames} — одновременно не больше двух`
                    : `Сейчас экран показывает ${othersNames}`
                  : voice.screenStarting
                    ? "Выбираем экран…"
                    : othersSharing.length
                      ? `Показать свой экран рядом с показом ${othersNames}`
                      : `Показать экран всем ${nouns.inside}`
              }
              disabled={slotsFull || voice.screenStarting || voice.status !== "connected"}
              onClick={() => setScreenDialogOpen(true)}
            />
          ))}
        {!mini && <ControlButton
          icon={<IconStarAudioSettings />}
          label="Микрофон и динамик"
          onClick={() => setDevicesOpen(true)}
        />}
        {!mini && detail.soundboard !== false && !visitor && (
          <ControlButton
            icon={<Music2 />}
            label="Звуковая панель"
            disabled={voice.status !== "connected"}
            onClick={() => setSoundsOpen(true)}
          />
        )}
        {!mini && recorderHere && !myRecordingHere && recorderHere.user_id !== myId && !visitor &&
          roleRank(detail.my_role) >= roleRank("moderator") && (
            <ControlButton
              icon={recordingPaused ? <IconPlayerPlay /> : <IconPlayerPause />}
              pressed={recordingPaused}
              label={recordingPaused
                ? `Продолжить запись — её ведёт ${presenceName(detail, recorderHere)}`
                : `Поставить на паузу запись, которую ведёт ${presenceName(detail, recorderHere)}`}
              onClick={() => void recording.pauseInRoom(detail.id, channel.id, !recordingPaused)}
            />
          )}
        {!mini && recorderHere && !myRecordingHere && recorderHere.user_id !== myId && !visitor &&
          roleRank(detail.my_role) >= roleRank("moderator") && (
            <ControlButton
              icon={<Square fill="currentColor" />}
              tone="off"
              label={`Остановить запись — её ведёт ${presenceName(detail, recorderHere)}`}
              onClick={() => {
                const name = presenceName(detail, recorderHere);
                if (window.confirm(`Остановить запись, которую ведёт ${name}? То, что успело записаться, сохранится в чате комнаты.`)) {
                  void recording.stopInRoom(detail.id, channel.id);
                }
              }}
            />
          )}
        {!mini && myRecordingHere && (
          <ControlButton
            icon={recordingPaused ? <IconPlayerPlay /> : <IconPlayerPause />}
            pressed={recordingPaused}
            label={recordingPaused
              ? "Продолжить запись"
              : "Поставить запись на паузу — пока она на паузе, ничего не записывается"}
            disabled={recording.stopping}
            onClick={() => void recording.setPaused(!recordingPaused)}
          />
        )}
        {mini ? null : myRecordingHere ? (
          <ControlButton
            icon={<Square fill="currentColor" />}
            tone="off"
            label="Остановить запись — она появится в чате комнаты"
            pressed
            disabled={recording.stopping}
            onClick={() => void recording.stop()}
          />
        ) : (
          canRecord &&
          !recorderHere && (
            <ControlButton
              icon={<CircleDot />}
              label={recording.starting ? "Включаем запись…" : "Записать встречу"}
              disabled={recording.starting || recording.stopping || voice.status !== "connected"}
              onClick={() => setRecordDialogOpen(true)}
            />
          )
        )}
        {canInvite && !visitor && (
          <ControlButton
            icon={<IconStarInvite />}
            label={`Позвать ${nouns.into}`}
            onClick={() => setInviteOpen(true)}
          />
        )}
        <button type="button" className={`${s.danger} ${s.leaveBtn}`} onClick={() => void voice.leave()}
          aria-label={words.leave} title={mini ? words.leave : undefined}>
          {mini ? "Выйти" : words.leave}
        </button>
      </div>
      {devicesOpen && (
        <Dialog title="Микрофон и динамик" onClose={() => setDevicesOpen(false)}>
          <AudioDevices />
          <div>
            <NoiseControls enabled={voice.noiseSuppression} toggle={voice.toggleNoise} live collapsible />
            <VoiceKeysSettings />
          </div>
        </Dialog>
      )}
      {soundsOpen && (
        <Dialog title="Звуковая панель" onClose={() => setSoundsOpen(false)}>
          <Soundboard detail={detail} channelId={channel.id} />
        </Dialog>
      )}
      {recordDialogOpen && (
        <Dialog title="Записать встречу?" onClose={() => setRecordDialogOpen(false)}>
          <ul className={s.recordingFacts}>
            <li>Все в комнате увидят «Идёт запись» и услышат сигнал.</li>
            <li>Записывается звук всех участников и показ экрана, отдельно — только звук.</li>
            <li>Если включена расшифровка по участникам, сервер также сохранит отдельные дорожки микрофонов.</li>
            <li>Пишет ваш браузер: не закрывайте вкладку, пока идёт запись.</li>
            <li>Запись можно поставить на паузу — на паузе ничего не записывается.</li>
            <li>Запись появится в чате комнаты, её увидят те, кто может войти в комнату. Хранится 90 дней.</li>
          </ul>
          <div className={s.dialogActions}>
            <button type="button" className={s.secondary} onClick={() => setRecordDialogOpen(false)}>
              Отмена
            </button>
            <button
              type="button"
              className={s.primary}
              onClick={() => {
                setRecordDialogOpen(false);
                void recording.start(detail.id, channel.id, channel.name);
              }}
            >
              Начать запись
            </button>
          </div>
        </Dialog>
      )}
      {screenDialogOpen && <ScreenShareDialog onStart={(mode, shareAudio) => void voice.startScreenShare(mode, shareAudio)}
        onClose={() => setScreenDialogOpen(false)} />}
      {inviteOpen && (
        <InviteDialog
          detail={detail}
          channel={channel}
          insideIds={new Set(presence.map((p) => p.user_id))}
          onClose={() => setInviteOpen(false)}
        />
      )}
    </>
  );
}

/** «Позвать» в комнату: участнику Звезды придёт «… зовёт вас в …». */
function InviteDialog({
  detail,
  channel,
  insideIds,
  onClose,
}: {
  detail: StarDetail;
  channel: StarChannel;
  insideIds: Set<string>;
  onClose: () => void;
}) {
  const myId = useAuthStore((st) => st.user?.id);
  const [sent, setSent] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const candidates = detail.members.filter((m) => m.user.id !== myId && !insideIds.has(m.user.id))
    .sort((a, b) => compareUsers(a.user, b.user));

  const invite = async (userId: string) => {
    setError(null);
    try {
      await useDoorsStore.getState().invite(detail.id, channel.id, userId);
      setSent((prev) => new Set(prev).add(userId));
    } catch (err) {
      setError(apiError(err));
    }
  };

  return (
    <Dialog title={`Позвать в «${channel.name}»`} onClose={onClose}>
      {candidates.length === 0 && <p className={s.hint}>Все участники Звезды уже здесь.</p>}
      <div className={s.list}>
        {candidates.map((m) => (
          <div key={m.user.id} className={s.listItem}>
            <UserAvatar username={displayName(m.user)} avatarUrl={m.user.avatar_url} size="sm" userId={m.user.id} />
            <div className={s.listMain}>
              <span className={s.listTitle}>{displayName(m.user)}</span>
              <MemberPresence userId={m.user.id} />
            </div>
            <button
              type="button"
              className={`${sent.has(m.user.id) ? s.secondary : s.primary} ${s.small}`}
              onClick={() => void invite(m.user.id)}
              disabled={sent.has(m.user.id)}
            >
              {sent.has(m.user.id) ? "Позвали ✓" : "Позвать"}
            </button>
          </div>
        ))}
      </div>
      {error && <div className={s.error}>{error}</div>}
    </Dialog>
  );
}

/** «в сети» / «был(а) 5 мин назад» — кого звать прямо сейчас. */
function MemberPresence({ userId }: { userId: string }) {
  const status = usePresence(userId);
  const text = usePresenceText(userId);
  if (!text) return null;
  const tone =
    { online: s.presenceOnline, away: s.presenceAway, busy: s.presenceBusy, none: "" }[presenceTone(status) ?? "none"] ?? "";
  return <span className={`${s.listSub} ${tone}`}>{text}</span>;
}

/** Громкость одного собеседника: 0…200 %, у каждого своя. Щелчок по проценту — снова 100 %. */
function PeerVolume({ userId, name }: { userId: string; name: string }) {
  const volume = useVoiceStore((st) => st.volumes[userId] ?? 1);
  const setPeerVolume = useVoiceStore((st) => st.setPeerVolume);
  const percent = Math.round(volume * 100);
  return (
    <div className={s.peerVolume}>
      <button
        type="button"
        className={s.peerVolumeIcon}
        onClick={() => setPeerVolume(userId, volume === 0 ? 1 : 0)}
        aria-label={volume === 0 ? `Вернуть звук ${name}` : `Заглушить ${name} для себя`}
        title={volume === 0 ? "Вернуть звук" : "Заглушить для себя"}
      >
        <IconStarVolume volume={volume} size={18} />
      </button>
      <input
        type="range"
        min={0}
        max={200}
        step={5}
        value={percent}
        onChange={(e) => setPeerVolume(userId, Number(e.target.value) / 100)}
        className={s.peerVolumeSlider}
        style={{ "--fill": `${percent / 2}%` } as React.CSSProperties}
        aria-label={`Громкость ${name}`}
        aria-valuetext={`${percent} %`}
        title="Слышно только вам"
      />
      <button
        type="button"
        className={`${s.peerVolumeValue} ${percent !== 100 ? s.peerVolumeChanged : ""}`}
        onClick={() => setPeerVolume(userId, 1)}
        disabled={percent === 100}
        title={percent === 100 ? "Громкость как есть" : "Вернуть 100 %"}
      >
        {percent}%
      </button>
    </div>
  );
}

/** Круглая стеклянная кнопка-иконка: подсказка при наведении, подпись — для экранных дикторов. */
function ControlButton({
  icon,
  label,
  onClick,
  tone = "default",
  pressed,
  disabled,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  tone?: "default" | "on" | "off" | "hand";
  pressed?: boolean;
  disabled?: boolean;
}) {
  const toneClass = tone === "on" ? s.ctrlOn : tone === "off" ? s.ctrlOff : tone === "hand" ? s.ctrlHand : "";
  return (
    <button
      type="button"
      className={`${s.ctrl} ${toneClass}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
    >
      {icon}
    </button>
  );
}

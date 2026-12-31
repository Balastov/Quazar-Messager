import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import PaneResizer from "../layout/PaneResizer";
import { CHANNELS_DEFAULT, CHANNELS_MAX, CHANNELS_MIN, CONTENT_MIN, useLayoutStore } from "../../store/layout";
import InboxBell from "../InboxBell";
import type { ChannelKind, StarChannel, StarMessage } from "../../api/stars";
import { useDoorsStore } from "../../store/doors";
import { defaultView, hasRoomChat, mentionsForStar, unreadForStar, useStarsStore } from "../../store/stars";
import UnreadBadge from "../chat/UnreadBadge";
import SwipeBack from "../../navigation/SwipeBack";
import StarOverview from "./StarOverview";
import StarFilesView from "./StarFilesView";
import StarTaskDialog from "./StarTaskDialog";
import StarTasksView from "./StarTasksView";
import { IconConstellation } from "../icons";
import ChannelDialog from "./ChannelDialog";
import ChannelSidebar from "./ChannelSidebar";
import Cabinet, { useGuideSync } from "./guide/Cabinet";
import GuideRoomDialog from "./guide/GuideRoomDialog";
import CreateStarDialog from "./CreateStarDialog";
import JoinStarDialog from "./JoinStarDialog";
import OfficeMap from "./OfficeMap";
import { useVoiceStore } from "../../store/voice";
import PlanetView, { RoomControls } from "./PlanetView";
import SatelliteView from "./SatelliteView";
import StargazerView from "./StargazerView";
import TelescopeView from "./TelescopeView";
import StarSettings, { type SettingsTab } from "./StarSettings";
import StarAvatar from "./StarAvatar";
import s from "./Constellation.module.css";
import MembersDock from "./MembersDock";
import MembersPanel from "./MembersPanel";
import ThreadPanel from "./ThreadPanel";
import w from "./Work.module.css";
import { useUiStore } from "../../store/ui";
import { StarProfiles } from "./StarProfiles";

type ChannelDialogState = { kind: ChannelKind; channel?: StarChannel; floorId?: string } | null;

const mobileWidth = "(max-width: 767px)";
const onMobile = () => window.matchMedia(mobileWidth).matches;
function subscribeViewport(change: () => void) {
  const media = window.matchMedia(mobileWidth);
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

export default function ConstellationView() {
  const loaded = useStarsStore((st) => st.loaded);
  const stars = useStarsStore((st) => st.stars);
  const details = useStarsStore((st) => st.details);
  const roomChatOpen = useStarsStore((st) => st.roomChatOpen);
  const activeStarId = useStarsStore((st) => st.activeStarId);
  const activeChannelByStar = useStarsStore((st) => st.activeChannelByStar);
  const unread = useStarsStore((st) => st.unread);
  const notice = useStarsStore((st) => st.notice);
  const joinDialog = useStarsStore((st) => st.joinDialog);
  const mobileChannelOpen = useStarsStore((st) => st.mobileChannelOpen);
  const threadOpen = useStarsStore((st) => st.thread !== null && st.thread.starId === st.activeStarId);
  const threadId = useStarsStore((st) => st.thread?.rootId);
  const closeThread = useStarsStore((st) => st.closeThread);
  const load = useStarsStore((st) => st.load);
  const selectStar = useStarsStore((st) => st.selectStar);
  const selectChannel = useStarsStore((st) => st.selectChannel);
  const setMobileChannelOpen = useStarsStore((st) => st.setMobileChannelOpen);
  const openJoinDialog = useStarsStore((st) => st.openJoinDialog);
  const dismissNotice = useStarsStore((st) => st.dismissNotice);
  const viewByStar = useStarsStore((st) => st.viewByStar);
  const setView = useStarsStore((st) => st.setView);
  const openTasks = useStarsStore((st) => st.openTasks);
  const closeTask = useStarsStore((st) => st.closeTask);
  const taskFocus = useStarsStore((st) => st.taskFocus);

  const [createOpen, setCreateOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  // Участники: на ПК — колонка справа (запоминаем), на телефоне — экран поверх.
  const membersOpen = useUiStore((st) => st.starMembersOpen);
  const setMembersOpen = useUiStore((st) => st.setStarMembersOpen);
  const [mobileMembers, setMobileMembers] = useState(false);
  const mobile = useSyncExternalStore(subscribeViewport, onMobile);
  // Компьютер: список каналов тянут за правый край и сворачивают (store/layout); на телефоне он — отдельный экран.
  const channelsCollapsed = useLayoutStore((st) => st.channelsCollapsed) && !mobile;
  const channelsWidth = useLayoutStore((st) => st.channelsWidth);
  const [dragChannels, setDragChannels] = useState<number | null>(null);
  const channelsW = dragChannels ?? channelsWidth ?? CHANNELS_DEFAULT;
  const rootRef = useRef<HTMLDivElement>(null);
  const [channelDialog, setChannelDialog] = useState<ChannelDialogState>(null);
  const [loadError, setLoadError] = useState(false);
  const [taskDraft, setTaskDraft] = useState<{ starId: string; source?: StarMessage } | null>(null);
  const [taskRevision, setTaskRevision] = useState(0);

  useEffect(() => {
    if (loaded) return;
    load().catch(() => setLoadError(true));
  }, [loaded, load]);

  // Канал на экране — значит прочитан. На телефоне — только когда он открыт поверх списка;
  // открыты карта офиса или «Файлы» — канала не видно.
  const activeView = activeStarId ? viewByStar[activeStarId] : undefined;
  const activeStar = stars.find((st) => st.id === activeStarId);
  const channelOnScreen = (activeView ?? defaultView(activeStar)) === "channel";
  useEffect(() => {
    const channelId = activeStarId ? activeChannelByStar[activeStarId] : null;
    if (!channelId || !unread[channelId] || document.visibilityState !== "visible" || !channelOnScreen) return;
    // Чат комнаты со скрытой панелью не прочитан: число остаётся на 💬 (прочтут, открыв панель).
    const channel = activeStarId ? details[activeStarId]?.channels.find((c) => c.id === channelId) : undefined;
    if (hasRoomChat(channel) && !roomChatOpen) return;
    const desktop = window.matchMedia("(min-width: 768px)").matches;
    if (desktop || mobileChannelOpen) void selectChannel(channelId);
  }, [activeStarId, activeChannelByStar, unread, mobileChannelOpen, selectChannel, channelOnScreen, details, roomChatOpen]);

  // Стуки в двери этой Звезды (кто может впускать — все, остальным — свои).
  const activeRole = stars.find((st) => st.id === activeStarId)?.my_role;
  useEffect(() => {
    // Посетитель по гостевой ссылке входит без стука и стуки других не видит.
    if (activeStarId && activeRole && activeRole !== "visitor") void useDoorsStore.getState().loadKnocks(activeStarId);
  }, [activeStarId, activeRole]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(dismissNotice, 6000);
    return () => clearTimeout(timer);
  }, [notice, dismissNotice]);

  const detail = activeStarId ? details[activeStarId] : undefined;
  useGuideSync(detail);
  const channelId = activeStarId ? (activeChannelByStar[activeStarId] ?? null) : null;
  const channel = detail?.channels.find((c) => c.id === channelId) ?? null;

  const view = detail ? (viewByStar[detail.id] ?? defaultView(detail)) : "channel";
  const overviewOpen = !!detail && detail.kind === "work" && detail.my_role !== "visitor" && view === "overview";
  const mapOpen = !!detail && detail.kind === "work" && view === "map";
  // Комната этой Звезды, где вы сейчас: её панель остаётся под картой офиса и «Обзором».
  const voiceStarId = useVoiceStore((st) => st.starId);
  const voiceChannelId = useVoiceStore((st) => st.channelId);
  const voiceStatus = useVoiceStore((st) => st.status);
  const myRoom =
    detail && voiceStarId === detail.id && voiceStatus !== "idle"
      ? (detail.channels.find((c) => c.id === voiceChannelId) ?? null)
      : null;
  const filesOpen = !!detail && view === "files";
  const stargazerOpen = !!detail?.stargazer_enabled && view === "stargazer";
  const tasksOpen = !!detail && detail.kind === "work" && detail.my_role !== "visitor" && view === "tasks";
  const telescopeOpen = !!detail?.telescope_enabled && view === "telescope";
  const separateScreen = tasksOpen || stargazerOpen || telescopeOpen;
  // Открыта Планета/Комната: «Участники» выезжают поверх неё, а не отдельной колонкой —
  // иначе комната сужается и нижний ряд кнопок (микрофон, камера…) съезжает влево.
  const roomOnScreen = !!channel && channel.kind !== "satellite" && !separateScreen && !filesOpen && !mapOpen && !overviewOpen;
  const membersShown = membersOpen && !threadOpen && detail?.my_role !== "visitor"
    && detail?.kind !== "guide";
  const focusedTask = tasksOpen && taskFocus?.starId === detail?.id ? taskFocus?.taskId : undefined;
  const currentTaskDraft = taskDraft?.starId === detail?.id ? taskDraft : null;
  const openTaskDraft = (source?: StarMessage) => {
    if (detail) setTaskDraft({ starId: detail.id, source });
  };
  const setMapOpen = (open: boolean) => {
    if (detail) setView(detail.id, open ? "map" : "channel");
  };

  const openChannel = (c: StarChannel) => {
    setMapOpen(false);
    void selectChannel(c.id);
    setMobileChannelOpen(true);
  };

  const renderContent = (onBack?: () => void) => {
    if (detail && telescopeOpen) {
      return <TelescopeView key={detail.id} starId={detail.id} onBack={onBack} />;
    }
    if (detail && stargazerOpen) {
      return <StargazerView key={detail.id} detail={detail} onBack={onBack} />;
    }
    if (detail && tasksOpen) {
      return <StarTasksView key={detail.id} detail={detail} revision={taskRevision} onBack={onBack}
        onCreate={() => openTaskDraft()} onSelect={(id) => void openTasks(detail.id, id)} />;
    }
    if (detail && filesOpen) {
      return <StarFilesView detail={detail} onBack={onBack} onOpenChannel={openChannel} />;
    }
    if (detail && overviewOpen) {
      return (
        <>
          <StarOverview key={detail.id} detail={detail} onBack={onBack} onOpenChannel={openChannel}
            onOpenMap={() => setView(detail.id, "map")} />
          {myRoom && <RoomControls detail={detail} channel={myRoom} />}
        </>
      );
    }
    if (detail && mapOpen) {
      return (
        <>
          <OfficeMap
            detail={detail}
            onBack={onBack}
            onOpenPlanet={openChannel}
            onAddRoom={(floorId) => setChannelDialog({ kind: "planet", floorId })}
          />
          {myRoom && <RoomControls detail={detail} channel={myRoom} />}
        </>
      );
    }
    if (!detail || !channel) {
      return (
        <div className={s.empty}>
          {detail
            ? detail.kind === "guide" ? (detail.channels.length ? "Выберите ученика слева" : "Здесь будет Комната ученика — добавьте первого слева")
            : `Выберите Спутник или ${detail.kind !== "gaming" ? "Комнату" : "Планету"} слева`
            : "Загрузка…"}
        </div>
      );
    }
    return channel.kind === "satellite" ? (
      <SatelliteView
        detail={detail}
        channel={channel}
        onBack={onBack}
        onEdit={() => setChannelDialog({ kind: "satellite", channel })}
        onCreateTask={openTaskDraft}
      />
    ) : (
      <PlanetView
        detail={detail}
        channel={channel}
        onBack={onBack}
        onEdit={() => setChannelDialog({ kind: "planet", channel })}
        aside={!onBack && detail && membersShown ? (besideChat) => <MembersDock detail={detail} overlay besideChat={besideChat} onClose={() => setMembersOpen(false)} /> : undefined}
      />
    );
  };

  return (
    <StarProfiles detail={detail}><div className={s.root} ref={rootRef}>
      <nav className={s.rail} aria-label="Звёзды" data-tour="star-rail">
        {/* Телефон: колокольчик (брони) — сверху; на компьютере он в левом меню. */}
        <InboxBell variant="floating" />
        {stars.map((star) => {
          const count = unreadForStar(unread, star.id);
          const mentions = mentionsForStar(unread, star.id);
          const active = star.id === activeStarId;
          return (
            <button
              key={star.id}
              type="button"
              className={`${active ? s.railStarActive : s.railStar} ${star.kind !== "gaming" ? s.railStarWork : ""}`}
              onClick={() => {
                void selectStar(star.id);
                setMobileChannelOpen(false);
              }}
              title={star.my_role === "visitor" ? `${star.name} — вы здесь по гостевой ссылке` : star.name}
              aria-label={star.name}
              aria-current={active}
            >
              <StarAvatar name={star.name} url={star.avatar_url} />
              <UnreadBadge count={count} mentions={mentions} className={s.badge} />
            </button>
          );
        })}
        {stars.length > 0 && <div className={s.railDivider} />}
        <button
          type="button"
          className={s.railAction}
          onClick={() => setCreateOpen(true)}
          data-tour="star-create"
          title="Создать Звезду"
          aria-label="Создать Звезду"
        >
          +
        </button>
        <button
          type="button"
          className={s.railAction}
          onClick={() => openJoinDialog()}
          data-tour="star-join"
          title="Вступить по приглашению"
          aria-label="Вступить по приглашению"
          style={{ fontSize: "calc(18px * var(--qz-text-scale))" }}
        >
          ↪
        </button>
        {detail && (
          <button
            type="button"
            className={`${s.railAction} ${s.railCollapse}`}
            onClick={() => useLayoutStore.getState().setChannelsCollapsed(!channelsCollapsed)}
            title={channelsCollapsed ? "Показать каналы (Ctrl+\\)" : "Скрыть каналы (Ctrl+\\)"}
            aria-label={channelsCollapsed ? "Показать список каналов" : "Скрыть список каналов"}
            aria-expanded={!channelsCollapsed}
          >
            {channelsCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
        )}
      </nav>

      {loaded && stars.length === 0 ? (
        <div className={s.sidebar} style={{ flex: 1 }}>
          <div className={s.empty}>
            <IconConstellation size={48} />
            <div className={s.emptyTitle} style={{ marginTop: 12 }}>
              Созвездие
            </div>
            <p className={s.hint} style={{ marginBottom: 16 }}>
              Звёзды — это общие пространства для компании или команды: текстовые Спутники,
              голосовые Планеты в игровых Звёздах и Комнаты в рабочих. Создайте свою или вступите
              по ссылке-приглашению.
            </p>
            <div className={s.list}>
              <button type="button" className={s.primary} onClick={() => setCreateOpen(true)}>
                Создать Звезду
              </button>
              <button type="button" className={s.secondary} onClick={() => openJoinDialog()}>
                У меня есть приглашение
              </button>
            </div>
          </div>
        </div>
      ) : detail ? (
        <>
          {!channelsCollapsed && <div className={s.sidebarSlot} style={{ "--qz-channels-w": `${channelsW}px` } as CSSProperties}>
          {detail.kind === "guide" ? <Cabinet detail={detail} activeChannelId={channelId} filesActive={filesOpen}
            onOpenFiles={() => { setView(detail.id, "files"); setMobileChannelOpen(true); }}
            onOpenChannel={openChannel} onOpenSettings={() => setSettingsTab("general")} /> : <ChannelSidebar
            detail={detail}
            activeChannelId={stargazerOpen || telescopeOpen ? null : channelId}
            overviewActive={overviewOpen}
            onOpenOverview={detail.kind === "work" ? () => {
              setView(detail.id, "overview");
              setMobileChannelOpen(true);
            } : undefined}
            mapActive={mapOpen}
            filesActive={filesOpen}
            tasksActive={tasksOpen}
            stargazerActive={stargazerOpen}
            onOpenStargazer={detail.stargazer_enabled ? () => {
              closeThread();
              setView(detail.id, "stargazer");
              setMobileChannelOpen(true);
            } : undefined}
            telescopeActive={telescopeOpen}
            onOpenTelescope={detail.telescope_enabled ? () => {
              closeThread();
              setView(detail.id, "telescope");
              setMobileChannelOpen(true);
            } : undefined}
            onOpenTasks={detail.kind === "work" ? () => void openTasks(detail.id) : undefined}
            onOpenMap={() => {
              setMapOpen(true);
              setMobileChannelOpen(true);
            }}
            onOpenFiles={() => {
              setView(detail.id, "files");
              setMobileChannelOpen(true);
            }}
            onOpenChannel={openChannel}
            onAddChannel={(kind) => setChannelDialog({ kind })}
            onAddRoom={(floorId) => setChannelDialog({ kind: "planet", floorId })}
            onEditChannel={(c) => setChannelDialog({ kind: c.kind, channel: c })}
            onOpenSettings={(tab) => setSettingsTab(tab ?? "general")}
            membersOpen={membersOpen}
            onToggleMembers={() => (mobile ? setMobileMembers(true) : setMembersOpen(!membersOpen))}
          />}
          {!mobile && (
            <PaneResizer
              label="Ширина списка каналов"
              width={channelsW}
              min={CHANNELS_MIN}
              max={() => Math.min(CHANNELS_MAX, (rootRef.current?.clientWidth ?? window.innerWidth) - 68 - CONTENT_MIN)}
              onChange={setDragChannels}
              onCommit={(width) => {
                setDragChannels(null);
                useLayoutStore.getState().setChannelsWidth(width);
              }}
              onReset={() => {
                setDragChannels(null);
                useLayoutStore.getState().setChannelsWidth(null);
              }}
              onCollapse={() => {
                setDragChannels(null);
                useLayoutStore.getState().setChannelsCollapsed(true);
              }}
            />
          )}
          </div>}
          <section className={s.content}>{(!separateScreen || !mobile) && renderContent()}</section>
          {threadOpen && (
            <div className={w.threadColumn}>
              <ThreadPanel detail={detail} onCreateTask={openTaskDraft} />
            </div>
          )}
          {membersShown && !roomOnScreen && (
            <div className={s.membersColumn}>
              <MembersDock detail={detail} onClose={() => setMembersOpen(false)} />
            </div>
          )}
          {mobileChannelOpen && (
            <SwipeBack className={s.mobileContent} screenId={telescopeOpen ? "telescope" : stargazerOpen ? "stargazer" : tasksOpen ? "tasks" : channelId} onBack={() => setMobileChannelOpen(false)}>
              {(!separateScreen || mobile) && renderContent(() => setMobileChannelOpen(false))}
            </SwipeBack>
          )}
          {/* После экрана канала — чтобы оказаться поверх него. */}
          {threadOpen && (
            <SwipeBack className={s.mobileContent} screenId={threadId} onBack={closeThread}>
              <ThreadPanel detail={detail} fullscreen onCreateTask={openTaskDraft} />
            </SwipeBack>
          )}
          {mobileMembers && (
            <SwipeBack className={s.mobileContent} screenId={detail.id} onBack={() => setMobileMembers(false)}>
              <MembersPanel detail={detail} onClose={() => setMobileMembers(false)} fullscreen />
            </SwipeBack>
          )}
        </>
      ) : (
        <div className={s.sidebar} style={{ flex: 1 }}>
          <div className={s.empty}>
            {loadError ? (
              <>
                Не удалось загрузить Созвездие.{" "}
                <button
                  type="button"
                  className={`${s.secondary} ${s.small}`}
                  onClick={() => {
                    setLoadError(false);
                    load().catch(() => setLoadError(true));
                  }}
                >
                  Повторить
                </button>
              </>
            ) : (
              "Загрузка…"
            )}
          </div>
        </div>
      )}

      {createOpen && <CreateStarDialog onClose={() => setCreateOpen(false)} />}
      {joinDialog && <JoinStarDialog key={joinDialog.code} />}
      {detail && settingsTab && (
        <StarSettings
          detail={detail}
          initialTab={settingsTab}
          onClose={() => setSettingsTab(null)}
        />
      )}
      {detail?.kind === "guide" && channelDialog?.channel && (
        <GuideRoomDialog detail={detail} channel={channelDialog.channel} onClose={() => setChannelDialog(null)} />
      )}
      {detail && detail.kind !== "guide" && channelDialog && (
        <ChannelDialog
          starKind={detail.kind}
          kind={channelDialog.kind}
          channel={channelDialog.channel}
          floors={detail.floors}
          defaultFloorId={channelDialog.floorId}
          canEditMap={detail.my_permissions.includes("edit_map")}
          members={detail.members}
          starId={detail.id}
          onClose={() => setChannelDialog(null)}
        />
      )}
      {detail && (focusedTask || currentTaskDraft) && (
        <StarTaskDialog
          key={focusedTask ?? currentTaskDraft?.source?.id ?? "new-task"}
          detail={detail}
          taskId={focusedTask}
          source={currentTaskDraft?.source}
          onClose={() => {
            setTaskDraft(null);
            closeTask();
          }}
          onSaved={(task) => {
            setTaskDraft(null);
            setTaskRevision((value) => value + 1);
            if (focusedTask) closeTask();
            else void openTasks(detail.id, task.id);
          }}
        />
      )}
      {notice && (
        <div className={s.notice} role="status">
          <span className={s.noticeText}>{notice}</span>
          <button type="button" className={s.close} onClick={dismissNotice} aria-label="Закрыть">
            ✕
          </button>
        </div>
      )}
    </div></StarProfiles>
  );
}

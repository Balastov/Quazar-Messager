import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { startAppBadge } from "../platform/appBadge";
import HelpDialog from "../help/HelpDialog";
import { useBlocksStore } from "../store/blocks";
import { useChatStore } from "../store/chat";
import { useCallStore } from "../store/call";
import { useCallViewStore } from "../store/callView";
import { PEER_WIDE_QUERY, useUiStore } from "../store/ui";
import {
  CHAT_LIST_COLLAPSED,
  CHAT_LIST_DEFAULT,
  CHAT_LIST_MAX,
  CHAT_LIST_MIN,
  CONTENT_MIN,
  FEED_MAX,
  useLayoutStore,
} from "../store/layout";
import PaneResizer from "../components/layout/PaneResizer";
import QuickSwitch from "../components/layout/QuickSwitch";
import { useDesktopShortcuts } from "../navigation/useDesktopShortcuts";
import { useMediaQuery } from "../navigation/useMediaQuery";
import { consumeMigrationUiFlag } from "../crypto/keys";
import { socket } from "../ws/socket";
import AppNav from "../components/AppNav";
import ContactsPane from "../components/ContactsPane";
import MessageView from "../components/MessageView";
import PeerPanel from "../components/PeerPanel";
import CallsView from "../components/CallsView";
import SettingsView from "../components/SettingsView";
import ToastStack from "../components/ToastStack";
import UserProfileHost from "../components/profile/UserProfileDialog";
import NotifyPrompt from "../components/NotifyPrompt";
import WallpaperHost from "../components/WallpaperHost";
import CallOverlay from "../components/CallOverlay";
import ConstellationView from "../components/constellation/ConstellationView";
import VoiceBarHost from "../components/constellation/VoiceBar";
import ScreenWindowHost from "../components/constellation/ScreenWindowHost";
import DoorToasts from "../components/constellation/DoorToasts";
import { useDoorsStore } from "../store/doors";
import { useInboxStore } from "../store/inbox";
import type { DoorLink } from "../notifications/notify";
import { takePendingGuestLink, takePendingInvite } from "../api/stars";
import { PENDING_LINKS_EVENT, setMessengerReady } from "../platform/openAppLink";
import { apiError } from "../components/constellation/rules";
import { useStarsStore } from "../store/stars";
import { useNotifyStore } from "../notifications/levels";
import { useAdminStore } from "../store/admin";

// Раздел владельцев ресурса — отдельным файлом, грузится только им.
const BlackHoleView = lazy(() => import("../components/blackhole/BlackHoleView"));
import { useStickersStore } from "../store/stickers";
import { useContactsStore } from "../store/contacts";
import { activityTracker } from "../presence/activity";
import { useVoiceStore } from "../store/voice";
import E2EKeyGate from "../components/E2EKeyGate";
import OfflineBanner from "../components/OfflineBanner";
import PasskeyOffer from "../components/PasskeyOffer";
import GamePrompt from "../components/GamePrompt";
import ContactsPrompt from "../components/ContactsPrompt";
import s from "./MessengerPage.module.css";
import PhoneVisibilityGate from "../components/profile/PhoneVisibilityGate";
import PhoneVerificationPrompt from "../components/profile/PhoneVerificationPrompt";
import ReturnToPlace from "../components/constellation/ReturnToPlace";
import { trackLastPlace } from "../store/lastPlace";
import { trackQuiet } from "../voice/shareQuiet";
import { trackHands } from "../voice/hands";
import { useAuthStore } from "../store/auth";
import FeedbackDialog from "../components/support/FeedbackDialog";
import SwipeBack from "../navigation/SwipeBack";
import TourHost from "../components/tour/TourHost";
import ShareDialog from "../components/chat/ShareDialog";
import { usePhoneLayout } from "../navigation/usePhoneLayout";
import { useBackButton } from "../platform/backButton";

type CallEventDetail = {
  callId?: string | null;
  chatId?: string | null;
  callerId?: string | null;
  callerName?: string | null;
  media?: { audio: boolean; video: boolean } | null;
};

export default function MessengerPage() {
  const isSuper = useAdminStore((st) => st.isSuper);
  const storedTab = useUiStore((st) => st.tab);
  const phone = usePhoneLayout();
  const userId = useAuthStore((st) => st.user?.id);
  // Где человек был, когда закрыл приложение, — чтобы при следующем входе предложить вернуться (ReturnToPlace).
  useEffect(() => (userId ? trackLastPlace(userId) : undefined), [userId]);
  // Выключил микрофон или динамики в комнате — это видят в списках участников.
  useEffect(() => (userId ? trackQuiet(userId) : undefined), [userId]);
  // Поднятые руки: моя — серверу, чужие — звуком.
  useEffect(() => (userId ? trackHands(userId) : undefined), [userId]);
  // Раздел «Чёрная дыра» запомнился, а роли уже нет — открываем чаты.
  // «Контакты» есть только на телефоне; окно расширили — переходим в чаты.
  const tab = (storedTab === "blackhole" && isSuper === false) || (storedTab === "contacts" && !phone) ? "chats" : storedTab;
  useEffect(() => {
    if (storedTab === "contacts" && !phone) useUiStore.setState({ tab: "chats" });
  }, [storedTab, phone]);
  const mobileChatOpen = useUiStore((st) => st.mobileChatOpen);
  // Личный звонок с перепиской рядом: звонок слева, справа только чат с этим человеком.
  const callView = useCallViewStore((st) => st.view);
  const inCall = useCallStore((st) => st.phase === "outgoing" || st.phase === "connecting" || st.phase === "active");
  const callBeside = callView === "chat" && inCall;
  // На телефоне свёрнутый звонок — полоска сверху: опускаем под неё весь мессенджер.
  const callMini = callView === "mini" && inCall && phone;
  const setMobileChatOpen = useUiStore((st) => st.setMobileChatOpen);
  const peerPanelOpen = useUiStore((st) => st.peerPanelOpen);
  const peerOverlayOpen = useUiStore((st) => st.peerOverlayOpen);
  // Панель собеседника помещается рядом с чатом только на широком окне; на узком — поверх чата.
  const peerWide = useMediaQuery(PEER_WIDE_QUERY);
  const chatListWidth = useLayoutStore((st) => st.chatListWidth);
  const chatListCollapsed = useLayoutStore((st) => st.chatListCollapsed) && !phone;
  const quickSwitchOpen = useLayoutStore((st) => st.quickSwitchOpen);
  const wideFeed = useLayoutStore((st) => st.wideFeed);
  // Пока тянут край списка — ширина здесь, в хранилище — когда отпустили.
  const [dragListWidth, setDragListWidth] = useState<number | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  useDesktopShortcuts(!phone);
  const listWidth = chatListCollapsed ? CHAT_LIST_COLLAPSED : (dragListWidth ?? chatListWidth ?? CHAT_LIST_DEFAULT);
  const feedbackOpen = useUiStore((st) => st.feedbackOpen);
  const activeChatId = useChatStore((st) => st.activeChatId);
  const selectChat = useChatStore((st) => st.selectChat);

  const showMobileChat =
    mobileChatOpen && !!activeChatId && (tab === "chats" || tab === "contacts");
  // «Назад» на телефоне, когда закрыть больше нечего (чат и окна закрывает SwipeBack и сами окна):
  // с другой вкладки — в «Чаты», а уже оттуда приложение свернётся.
  useBackButton(() => useUiStore.getState().setTab("chats"), phone && tab !== "chats", { fallback: true });

  useEffect(() => {
    if (consumeMigrationUiFlag()) {
      useChatStore.setState({ showMigrationNotice: true });
    }
    useUiStore.setState({ mobileChatOpen: false });
    void useStickersStore.getState().load();
    void useContactsStore.getState().load();
    void useBlocksStore.getState().load().catch(() => {});
    // Мои уровни уведомлений (чаты, Звёзды, Спутники) — общие для всех устройств.
    void useNotifyStore.getState().load().catch(() => {});
    // Непрочитанное в Звёздах — сразу, для значка «Созвездия», не дожидаясь, пока его откроют.
    void useStarsStore.getState().syncUnread();
    // Число непрочитанных на значке приложения (Dock, панель задач, PWA).
    const stopBadge = startAppBadge();
    void useAdminStore.getState().check();

    // «В сети» / «отошёл»: следим, работают ли с этим устройством.
    activityTracker?.start();
    activityTracker?.setIdleAfter(useUiStore.getState().idleMinutes);
    if (useUiStore.getState().systemIdle) void activityTracker?.startSystemIdle(false);
    // Звонок или Планета/Комната — человек на встрече, а не «отошёл».
    const syncInCall = () => {
      const phase = useCallStore.getState().phase;
      const inCall = phase !== "idle" && phase !== "ended";
      activityTracker?.setInCall(inCall || useVoiceStore.getState().status !== "idle");
    };
    syncInCall();
    const unsubCall = useCallStore.subscribe(syncInCall);
    const unsubVoice = useVoiceStore.subscribe(syncInCall);
    const unsubUi = useUiStore.subscribe((st, prev) => {
      if (st.idleMinutes !== prev.idleMinutes) activityTracker?.setIdleAfter(st.idleMinutes);
    });

    // Открыли по уведомлению двери комнаты: ?star=…&planet=…&door=…
    const params = new URLSearchParams(window.location.search);
    const door = params.get("door") as DoorLink["door"] | null;
    const starId = params.get("star");
    const planetId = params.get("planet");
    if (door && starId && planetId) {
      void useDoorsStore.getState().openDoorLink({
        starId,
        channelId: planetId,
        door,
        knockId: params.get("knock"),
        lobbyChannelId: params.get("lobby"),
        action: params.get("do"),
      });
      window.history.replaceState({}, "", "/");
    }
    // Открыли уведомление зелёного колокольчика (бронь): ?inbox=…&star=…&channel=…
    const inboxId = params.get("inbox");
    const channelLink = params.get("channel");
    if (inboxId) {
      void useInboxStore.getState().openLink({ notificationId: inboxId, starId, channelId: channelLink });
      window.history.replaceState({}, "", "/");
    }
    // Открыли по уведомлению о сообщении Спутника: ?star=…&channel=…
    if (!inboxId && !door && starId && channelLink) {
      const messageId = params.get("message");
      if (messageId) void useStarsStore.getState().jumpTo({id: messageId, star_id: starId, channel_id: channelLink, thread_id: params.get("thread")});
      else void useStarsStore.getState().openChannelLink(starId, channelLink);
      window.history.replaceState({}, "", "/");
    }
    const onOpenStar = (e: Event) => {
      const detail = (e as CustomEvent<{ starId: string; channelId: string; messageId?: string; threadId?: string }>).detail;
      if (detail?.starId && detail.channelId) {
        if (detail.messageId) void useStarsStore.getState().jumpTo({id: detail.messageId, star_id: detail.starId, channel_id: detail.channelId, thread_id: detail.threadId});
        else void useStarsStore.getState().openChannelLink(detail.starId, detail.channelId);
      }
    };
    window.addEventListener("quazar-open-star", onOpenStar);
    const onOpenInbox = (e: Event) => {
      const detail = (e as CustomEvent<{ notificationId?: string; starId?: string; channelId?: string }>).detail;
      if (detail) void useInboxStore.getState().openLink(detail);
    };
    window.addEventListener("quazar-open-inbox", onOpenInbox);
    const onDoor = (e: Event) => {
      const link = (e as CustomEvent<DoorLink>).detail;
      if (link?.starId && link.channelId) void useDoorsStore.getState().openDoorLink(link);
    };
    window.addEventListener("quazar-star-door", onDoor);

    // Приглашение и гостевая ссылка — открытые до входа или пришедшие в уже открытое приложение.
    const openPendingLinks = () => {
      const inviteCode = takePendingInvite();
      if (inviteCode) {
        useUiStore.getState().setTab("stars");
        useStarsStore.getState().openJoinDialog(inviteCode);
      }
      // Гостевая ссылка в Комнату, открытая под своим аккаунтом.
      const guestCode = takePendingGuestLink();
      if (guestCode) {
        void useStarsStore
          .getState()
          .openGuestLink(guestCode)
          .catch((err) => {
            useUiStore.getState().setTab("stars");
            useStarsStore.setState({ notice: apiError(err, "Гостевая ссылка не открылась") });
          });
      }
    };
    openPendingLinks();
    window.addEventListener(PENDING_LINKS_EVENT, openPendingLinks);
    setMessengerReady(true);
    return () => {
      setMessengerReady(false);
      window.removeEventListener(PENDING_LINKS_EVENT, openPendingLinks);
      window.removeEventListener("quazar-star-door", onDoor);
      window.removeEventListener("quazar-open-star", onOpenStar);
      window.removeEventListener("quazar-open-inbox", onOpenInbox);
      activityTracker?.stop();
      unsubCall();
      unsubVoice();
      unsubUi();
      stopBadge();
    };
  }, []);

  useEffect(() => {
    if (mobileChatOpen && !activeChatId) {
      setMobileChatOpen(false);
    }
  }, [mobileChatOpen, activeChatId, setMobileChatOpen]);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const chatId = (e as CustomEvent<{ chatId: string }>).detail?.chatId;
      if (chatId) {
        void selectChat(chatId);
        useUiStore.getState().setTab("chats");
        useUiStore.getState().setMobileChatOpen(true);
      }
    };
    window.addEventListener("quazar-open-chat", onOpen);
    return () => window.removeEventListener("quazar-open-chat", onOpen);
  }, [selectChat]);

  useEffect(() => {
    const applyCall = (
      detail: CallEventDetail | undefined,
      action?: "accept" | "reject"
    ) => {
      if (!detail?.callId || !detail.chatId) return;
      useCallStore.getState().prepareIncomingFromPush({
        callId: detail.callId,
        chatId: detail.chatId,
        callerId: detail.callerId,
        callerName: detail.callerName,
        media: detail.media,
      });
      void selectChat(detail.chatId);
      useUiStore.getState().setTab("chats");
      useUiStore.getState().setMobileChatOpen(true);
      if (action === "reject") {
        void socket.waitUntilOpen().then((ok) => {
          if (ok) useCallStore.getState().reject();
        });
      }
      if (action === "accept") {
        void socket.waitUntilOpen().then((ok) => {
          if (ok) void useCallStore.getState().accept();
        });
      }
    };

    const onOpenCall = (e: Event) => {
      applyCall((e as CustomEvent<CallEventDetail>).detail);
    };
    const onAccept = (e: Event) => {
      applyCall((e as CustomEvent<CallEventDetail>).detail, "accept");
    };
    const onReject = (e: Event) => {
      applyCall((e as CustomEvent<CallEventDetail>).detail, "reject");
    };

    window.addEventListener("quazar-open-call", onOpenCall);
    window.addEventListener("quazar-accept-call", onAccept);
    window.addEventListener("quazar-reject-call", onReject);

    const params = new URLSearchParams(window.location.search);
    const callId = params.get("call");
    const chatId = params.get("chat");
    const callAction = params.get("callAction");
    if (callId && chatId) {
      applyCall(
        { callId, chatId },
        callAction === "accept" ? "accept" : callAction === "reject" ? "reject" : undefined
      );
      params.delete("call");
      params.delete("callAction");
      const next = params.toString();
      window.history.replaceState({}, "", next ? `/?${next}` : "/");
    }

    return () => {
      window.removeEventListener("quazar-open-call", onOpenCall);
      window.removeEventListener("quazar-accept-call", onAccept);
      window.removeEventListener("quazar-reject-call", onReject);
    };
  }, [selectChat]);

  // Последний эффект: обработчики «открыть чат / звонок / комнату» уже на месте — уведомление приложения
  // для Android, нажатое до этого (запуск, вход), может открыть своё.
  useEffect(() => {
    window.dispatchEvent(new Event("quazar-messenger-ready"));
    return () => { window.dispatchEvent(new Event("quazar-messenger-gone")); };
  }, []);

  return (
    <div
      className={[s.root, callBeside ? s.callBeside : "", callMini ? s.callMini : ""].filter(Boolean).join(" ")}
      style={phone ? undefined : ({ "--qz-list-w": `${listWidth}px`, "--qz-feed-max": wideFeed ? "100%" : `${FEED_MAX}px` } as CSSProperties)}
    >
      <AppNav />

      <div
        ref={mainRef}
        className={`${s.main} ${showMobileChat ? s.mainChatOpen : ""} ${
          tab === "stars" ? "" : s.mainUnderNav
        }`}
      >
        {(tab === "contacts" || tab === "chats") && (
          <>
            <div className={s.listPane}>
              <ContactsPane
                collapsed={chatListCollapsed}
                onToggleCollapsed={phone ? undefined : () => useLayoutStore.getState().setChatListCollapsed(!chatListCollapsed)}
              />
              {!phone && !chatListCollapsed && (
                <PaneResizer
                  label="Ширина списка чатов"
                  width={listWidth}
                  min={CHAT_LIST_MIN}
                  max={() => Math.min(CHAT_LIST_MAX, (mainRef.current?.clientWidth ?? window.innerWidth) - CONTENT_MIN)}
                  onChange={setDragListWidth}
                  onCommit={(width) => {
                    setDragListWidth(null);
                    useLayoutStore.getState().setChatListWidth(width);
                  }}
                  onReset={() => {
                    setDragListWidth(null);
                    useLayoutStore.getState().setChatListWidth(null);
                  }}
                  onCollapse={() => {
                    setDragListWidth(null);
                    useLayoutStore.getState().setChatListCollapsed(true);
                  }}
                />
              )}
            </div>
            <div className={s.chatPane}>
              <MessageView acceptShare={!phone} />
              {tab === "chats" && !phone && (peerWide ? peerPanelOpen : peerOverlayOpen) && (
                <PeerPanel
                  overlay={!peerWide}
                  onClose={() =>
                    peerWide
                      ? useUiStore.getState().setPeerPanelOpen(false)
                      : useUiStore.getState().setPeerOverlayOpen(false)
                  }
                />
              )}
            </div>
          </>
        )}

        {tab === "stars" && (
          <div className={s.fullPane}>
            <ConstellationView />
          </div>
        )}

        {tab === "calls" && (
          <div className={s.fullPane}>
            <CallsView />
          </div>
        )}

        {tab === "settings" && (
          <div className={s.fullPane}>
            <SettingsView />
          </div>
        )}

        {tab === "blackhole" && isSuper && (
          <div className={s.fullPane}>
            <Suspense fallback={null}>
              <BlackHoleView />
            </Suspense>
          </div>
        )}
      </div>

      {showMobileChat && (
        <SwipeBack className={s.mobileChat} screenId={activeChatId} onBack={() => setMobileChatOpen(false)}>
          <MessageView showBack acceptShare={phone} />
        </SwipeBack>
      )}

      {!showMobileChat && <NotifyPrompt />}
      <ToastStack />
      <UserProfileHost />
      <E2EKeyGate />
      <OfflineBanner />
      <PasskeyOffer />
      <GamePrompt />
      <PhoneVisibilityGate />
      <PhoneVerificationPrompt />
      <ReturnToPlace />
      <ContactsPrompt />
      <VoiceBarHost />
      <ScreenWindowHost />
      <DoorToasts />
      <CallOverlay />
      <WallpaperHost />
      <TourHost />
      <HelpDialog />
      <ShareDialog />
      {quickSwitchOpen && !phone && <QuickSwitch />}
      {feedbackOpen && <FeedbackDialog onClose={() => useUiStore.getState().setFeedbackOpen(false)} />}
    </div>
  );
}

import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAuthStore } from "../store/auth";
import StatusPicker from "./StatusPicker";
import PremiumBadge from "./premium/PremiumBadge";
import CustomStatusEditor from "./status/CustomStatusEditor";
import CustomStatusBadge from "./status/CustomStatusBadge";
import GameBadge from "./status/GameBadge";
import { useChatStore } from "../store/chat";
import { useStarsStore } from "../store/stars";
import { useUiStore, type AppTab } from "../store/ui";
import { useAdminStore } from "../store/admin";
import { useUnreadStore } from "../store/unread";
import { useNotifyStore } from "../notifications/levels";
import { unreadTotals } from "../platform/appBadge";
import { MessageSquareHeart, Orbit } from "lucide-react";
import UserAvatar from "./UserAvatar";
import {
  IconCalls,
  IconChat,
  IconConstellation,
  IconSettings,
} from "./icons";
import s from "./AppNav.module.css";
import f from "./support/Support.module.css";
import { displayName } from "../utils/profile";
import AppVersion from "./AppVersion";
import InboxBell from "./InboxBell";
import { PhoneAppsDialog, phoneQrUseful } from "./PhoneApps";
import DesktopDownloadButton from "./DesktopDownloadButton";
import { DesktopDownloadContext } from "./DesktopDownloadContext";
import { useBackButton } from "../platform/backButton";
import QuazarMark from "./brand/QuazarMark";
import ExitButtons, { ExitDialog, type ExitKind } from "./exit/ExitButtons";

const ITEMS: { id: AppTab; label: string; Icon: typeof IconChat }[] = [
  { id: "chats", label: "Чаты", Icon: IconChat },
  { id: "stars", label: "Созвездие", Icon: IconConstellation },
  { id: "calls", label: "Звонки", Icon: IconCalls },
  { id: "settings", label: "Настройки", Icon: IconSettings },
];

/** Только владельцам ресурса — последним пунктом. */
const BLACK_HOLE = { id: "blackhole" as AppTab, label: "Чёрная дыра", Icon: Orbit as unknown as typeof IconChat };

export default function AppNav() {
  const downloads = useContext(DesktopDownloadContext);
  const tab = useUiStore((st) => st.tab);
  const setTab = useUiStore((st) => st.setTab);
  const mobileChatOpen = useUiStore((st) => st.mobileChatOpen);
  const activeChatId = useChatStore((st) => st.activeChatId);
  const starChannelOpen = useStarsStore((st) => st.mobileChannelOpen);
  const hideBottomNav =
    (mobileChatOpen && !!activeChatId) || (tab === "stars" && starChannelOpen);
  const user = useAuthStore((st) => st.user);
  const [statusOpen, setStatusOpen] = useState(false);
  const [phoneApps, setPhoneApps] = useState(false);
  const [exiting, setExiting] = useState<ExitKind | null>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<{ left: number; bottom: number } | null>(null);

  // Меню — в портале на уровне страницы: панели справа стеклянные (backdrop-filter), у каждой
  // свой слой, и меню внутри навигации оказывалось под ними. Ставим его рядом с аватаркой.
  useLayoutEffect(() => {
    if (!statusOpen) return;
    const place = () => {
      const r = profileRef.current?.getBoundingClientRect();
      if (r) setAnchor({ left: r.right + 12, bottom: Math.max(8, window.innerHeight - r.bottom) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [statusOpen]);

  useBackButton(() => setStatusOpen(false), statusOpen);
  // Клик мимо или Esc — закрыть выбор статуса.
  useEffect(() => {
    if (!statusOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!profileRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        setStatusOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setStatusOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [statusOpen]);

  const isSuper = useAdminStore((st) => st.isSuper);
  const newsDrafts = useAdminStore((st) => st.newsDrafts);
  const ticketsUnread = useAdminStore((st) => st.ticketsUnread);
  const openReports = useAdminStore((st) => st.openReports);
  // Новое без числа (жалобы, новость ждёт одобрения) — зелёная точка; непрочитанные обращения — числом.
  const holeNews = [openReports > 0 && "жалобы ждут решения", newsDrafts > 0 && "новость ждёт одобрения"].filter(Boolean).join(", ");
  const items = isSuper ? [...ITEMS, BLACK_HOLE] : ITEMS;
  // Всего непрочитанных — на значке «Чат». Чаты с выключенными уведомлениями не считаем.
  const unreadCounts = useUnreadStore((st) => st.counts);
  const notifySettings = useNotifyStore((st) => st.settings);
  // На «Созвездии» — сумма по всем Звёздам, как на их значках; выключенные каналы не считаем.
  // То же число (чаты + Звёзды) — на значке приложения (platform/appBadge.ts).
  const starUnread = useStarsStore((st) => st.unread);
  const starDetails = useStarsStore((st) => st.details);
  const { chats: totalUnread, stars: starsTotal } = unreadTotals(unreadCounts, notifySettings, starUnread, starDetails);
  const counts: Partial<Record<AppTab, number>> = { chats: totalUnread, stars: starsTotal, blackhole: ticketsUnread };
  const labelOf = (id: AppTab, label: string) => (counts[id] ? `${label}, непрочитанных: ${counts[id]}` : undefined);
  const renderItems = (variant: "side" | "bottom", ids?: AppTab[]) =>
    items.filter(({ id }) => !ids || ids.includes(id)).map(({ id, label, Icon }) => {
      const active = tab === id;
      const cls =
        variant === "side"
          ? active
            ? s.itemActive
            : s.item
          : active
            ? s.bottomItemActive
            : id === "stars"
              ? `${s.bottomItem} ${s.bottomCenter}`
              : s.bottomItem;
      return (
        <button
          key={id}
          type="button"
          className={cls}
          data-tour={`nav-${id}`}
          onClick={() => setTab(id)}
          aria-label={labelOf(id, label)}
          title={variant === "side" ? label : undefined}
        >
          <span className={s.iconWrap}>
            <Icon size={variant === "side" ? 22 : 20} />
            {id === "blackhole" && holeNews && !ticketsUnread && (
              <span className={s.attentionDot} aria-label={`В Чёрной дыре новое: ${holeNews}`} title={`Новое: ${holeNews}`} />
            )}
            {!!counts[id] && (
              <span className={s.unreadBadge} aria-hidden>
                {counts[id]! > 99 ? "99+" : counts[id]}
              </span>
            )}
          </span>
          <span className={s.label}>{label}</span>
        </button>
      );
    });

  return (
    <>
      <aside className={s.side}>
        <div className={s.brand}>
          <QuazarMark className={s.logo} title="Quazar" />
          <AppVersion />
        </div>
        <InboxBell variant="side" />
        <nav className={s.navItems} data-tour="nav">{renderItems("side")}</nav>
        {downloads && downloads.os !== "windows" && downloads.os !== "mac" && <DesktopDownloadButton variant="nav" />}
        <button
          type="button"
          className={f.navButton}
          data-tour="feedback"
          onClick={() => useUiStore.getState().setFeedbackOpen(true)}
          title="Обратная связь: предложение, вопрос или ошибка"
          aria-label="Обратная связь"
        >
          <MessageSquareHeart size={22} />
        </button>
        {user && (
          <div className={s.profile} ref={profileRef}>
            <button
              type="button"
              className={s.profileBtn}
              data-tour="profile"
              onClick={() => setStatusOpen((open) => !open)}
              aria-expanded={statusOpen}
              title="Статус: свой, на встрече, не беспокоить"
            >
              <UserAvatar username={displayName(user)} avatarUrl={user.avatar_url} size="sm" userId={user.id} />
              <span className={s.profileName}>
                <CustomStatusBadge userId={user.id} compact /> <GameBadge userId={user.id} compact /> {displayName(user)}
                {user.is_premium && <PremiumBadge size={11} />}
              </span>
            </button>
            {statusOpen &&
              anchor &&
              createPortal(
                <div
                  ref={popoverRef}
                  className={s.statusPopover}
                  style={{ left: anchor.left, bottom: anchor.bottom }}
                  role="dialog"
                  aria-label="Статус"
                >
                  <div className={s.statusTitle}>Свой статус</div>
                  <CustomStatusEditor onDone={() => setStatusOpen(false)} />
                  <div className={s.statusTitle} style={{ marginTop: 16 }}>
                    На встрече или не беспокоить
                  </div>
                  <StatusPicker onDone={() => setStatusOpen(false)} />
                  <button
                    type="button"
                    className={s.statusLink}
                    onClick={() => {
                      setStatusOpen(false);
                      useUiStore.getState().openSettings("status");
                    }}
                  >
                    Настройки статуса
                  </button>
                  {phoneQrUseful() && (
                    <button
                      type="button"
                      className={s.statusLink}
                      onClick={() => {
                        setStatusOpen(false);
                        setPhoneApps(true);
                      }}
                    >
                      Quazar на телефон
                    </button>
                  )}
                  <ExitButtons
                    onPick={(kind) => {
                      setStatusOpen(false);
                      setExiting(kind);
                    }}
                  />
                </div>,
                document.body
              )}
          </div>
        )}
      </aside>
      {phoneApps && <PhoneAppsDialog onClose={() => setPhoneApps(false)} />}
      {exiting && <ExitDialog kind={exiting} onClose={() => setExiting(null)} />}
      {!hideBottomNav && <nav className={s.bottom} data-tour="nav">
        {/* «Созвездие» — точно в центре, сколько бы пунктов ни было по бокам («Чёрная дыра» есть не у всех). */}
        <div className={s.bottomGroup}>{renderItems("bottom", ["chats", "calls"])}</div>
        {renderItems("bottom", ["stars"])}
        <div className={s.bottomGroup}>{renderItems("bottom", ["settings", "blackhole"])}</div>
      </nav>}
    </>
  );
}

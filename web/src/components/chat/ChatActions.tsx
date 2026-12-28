import { useCallback, useState } from "react";
import { Ban, Bell, Flag, MessageSquarePlus, ShieldCheck, Timer } from "lucide-react";
import type { Chat } from "../../api/types";
import { ttlLabel } from "../../chat/ttl";
import { useAuthStore } from "../../store/auth";
import { useUiStore } from "../../store/ui";
import { useBlocksStore } from "../../store/blocks";
import { useProfileStore } from "../../store/profile";
import { useChatStore } from "../../store/chat";
import MessageMenu, { type MenuAction } from "../messages/MessageMenu";
import ReportDialog from "./ReportDialog";
import NotifyDialog from "../NotifyDialog";
import { CHAT_DEFAULT, chatLevel, levelSummary, settingKey, useNotifyStore } from "../../notifications/levels";
import { chatTitle } from "../../store/chat";
import TtlDialog from "./TtlDialog";

interface Props {
  chat: Chat;
  className: string;
  title?: string;
  /** Пункты из шапки, которые на телефоне не помещаются (поиск, фон чата), — в начало меню. */
  extra?: MenuAction[];
  children: React.ReactNode;
}

/**
 * Кнопка «⋯» / «Ещё» у чата: проверка шифрования, исчезающие сообщения,
 * блокировка и жалоба. Меню и окна живут здесь же.
 */
export default function ChatActions({ chat, className, title = "Ещё", extra = [], children }: Props) {
  const myId = useAuthStore((st) => st.user?.id);
  const setShowE2ePanel = useChatStore((st) => st.setShowE2ePanel);
  const blockedIds = useBlocksStore((st) => st.ids);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<"ttl" | "report" | "notify" | null>(null);
  const notifySettings = useNotifyStore((st) => st.settings);
  const closeMenu = useCallback(() => setMenuAt(null), []);

  const peer = chat.type === "direct" ? chat.members.find((m) => m.user.id !== myId)?.user : undefined;
  const blocked = !!peer && blockedIds.includes(peer.id);
  const myRole = chat.members.find((m) => m.user.id === myId)?.role;
  const canChangeTtl = chat.type !== "group" || myRole === "owner" || myRole === "admin";

  // Что именно блокировать, выбирают в профиле.
  const openBlock = () => {
    if (!peer) return;
    useProfileStore.getState().open({
      userId: peer.id,
      hint: { username: peer.username, display_name: peer.display_name, avatar_url: peer.avatar_url },
      block: true,
    });
  };

  const actions: MenuAction[] = [...extra];
  if (chat.type !== "saved") {
    const summary = levelSummary(chatLevel(notifySettings, chat.id), notifySettings[settingKey("chat", chat.id)]);
    actions.push({ icon: <Bell size={18} />, label: `Уведомления: ${summary.toLowerCase()}`, onClick: () => setDialog("notify") });
  }
  if (chat.type === "direct") actions.push({ icon: <ShieldCheck size={18} />, label: "Проверка шифрования", onClick: () => setShowE2ePanel(true) });
  // Переписка с поддержкой не исчезает: по ней команда разбирает обращения.
  if (chat.type !== "support" && chat.type !== "news") {
    actions.push({
      icon: <Timer size={18} />, label: chat.ttl_seconds ? `Исчезающие: ${ttlLabel(chat.ttl_seconds)}` : "Исчезающие сообщения",
      onClick: () => setDialog("ttl"),
    });
  } else if (chat.type === "support") {
    actions.push({ icon: <MessageSquarePlus size={18} />, label: "Новое обращение", onClick: () => useUiStore.getState().setFeedbackOpen(true) });
  }
  if (peer) {
    actions.push({ icon: <Ban size={18} />, label: blocked ? "Блокировка…" : "Заблокировать…", danger: !blocked, onClick: openBlock });
    actions.push({ icon: <Flag size={18} />, label: "Пожаловаться", danger: true, onClick: () => setDialog("report") });
  }

  return (
    <>
      <button
        type="button"
        className={className}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenuAt({ x: r.right - 220, y: r.bottom + 6 });
        }}
      >
        {children}
      </button>
      {menuAt && <MessageMenu at={menuAt} reaction={null} actions={actions} onClose={closeMenu} />}
      {dialog === "ttl" && <TtlDialog chat={chat} canChange={canChangeTtl} onClose={() => setDialog(null)} />}
      {dialog === "notify" && (
        <NotifyDialog
          scope="chat"
          targetId={chat.id}
          place={`чате «${chatTitle(chat, myId)}»`}
          inherited={CHAT_DEFAULT}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "report" && peer && (
        <ReportDialog userId={peer.id} username={peer.username} chatId={chat.id} onClose={() => setDialog(null)} />
      )}
    </>
  );
}

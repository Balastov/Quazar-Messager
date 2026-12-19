import { useEffect, useMemo, useRef, useState } from "react";
import { Hash, MessageCircle, Orbit, Star } from "lucide-react";
import Dialog from "../constellation/Dialog";
import c from "../constellation/Constellation.module.css";
import { chatTitle, SAVED_CHAT_TITLE, useChatStore } from "../../store/chat";
import { useAuthStore } from "../../store/auth";
import { useStarsStore } from "../../store/stars";
import { useUiStore } from "../../store/ui";
import { showOpenedChat } from "../../chat/showOpenedChat";
import { useLayoutStore } from "../../store/layout";
import s from "./QuickSwitch.module.css";

type Item =
  | { kind: "chat"; id: string; title: string; hint: string }
  | { kind: "channel"; id: string; starId: string; title: string; hint: string; planet: boolean }
  | { kind: "star"; id: string; title: string; hint: string };

const MAX_SHOWN = 40;

/** Быстрый переход (Ctrl+K): чаты, Спутники и Комнаты, Звёзды — по части названия. */
export default function QuickSwitch() {
  const close = () => useLayoutStore.getState().setQuickSwitchOpen(false);
  const chats = useChatStore((st) => st.chats);
  const myId = useAuthStore((st) => st.user?.id);
  const stars = useStarsStore((st) => st.stars);
  const details = useStarsStore((st) => st.details);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const all = useMemo<Item[]>(() => {
    const items: Item[] = [];
    for (const ch of chats) {
      if (ch.type === "news") continue;
      items.push({
        kind: "chat",
        id: ch.id,
        title: ch.type === "saved" ? SAVED_CHAT_TITLE : chatTitle(ch, myId),
        hint: ch.type === "group" ? "Группа" : "Чат",
      });
    }
    for (const star of stars) {
      items.push({ kind: "star", id: star.id, title: star.name, hint: "Звезда" });
      for (const channel of details[star.id]?.channels ?? []) {
        items.push({
          kind: "channel",
          id: channel.id,
          starId: star.id,
          title: channel.name,
          hint: star.name,
          planet: channel.kind === "planet",
        });
      }
    }
    return items;
  }, [chats, myId, stars, details]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return all.slice(0, MAX_SHOWN);
    // Сначала — где название начинается с запроса, потом — где он внутри.
    const starts = all.filter((it) => it.title.toLowerCase().startsWith(q));
    const inside = all.filter((it) => !it.title.toLowerCase().startsWith(q) && it.title.toLowerCase().includes(q));
    return [...starts, ...inside].slice(0, MAX_SHOWN);
  }, [all, query]);

  useEffect(() => setCursor(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const open = (item: Item) => {
    close();
    if (item.kind === "chat") {
      void showOpenedChat(() => useChatStore.getState().selectChat(item.id));
      useUiStore.getState().setTab("chats");
    } else if (item.kind === "channel") {
      void useStarsStore.getState().openChannelLink(item.starId, item.id);
    } else {
      useUiStore.getState().setTab("stars");
      void useStarsStore.getState().selectStar(item.id);
    }
  };

  return (
    <Dialog title="Быстрый переход" onClose={close} className={s.dialog}>
      <input
        className={c.input}
        placeholder="Чат, Спутник, Комната или Звезда"
        value={query}
        autoFocus
        aria-label="Куда перейти"
        aria-controls="quick-switch-list"
        aria-activedescendant={shown[cursor] ? `quick-switch-${cursor}` : undefined}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setCursor((i) => Math.min(shown.length - 1, i + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setCursor((i) => Math.max(0, i - 1));
          } else if (e.key === "Enter" && shown[cursor]) {
            e.preventDefault();
            open(shown[cursor]);
          }
        }}
      />
      <div className={s.list} id="quick-switch-list" role="listbox" ref={listRef}>
        {shown.map((item, index) => {
          const Icon = item.kind === "chat" ? MessageCircle : item.kind === "star" ? Star : item.planet ? Orbit : Hash;
          return (
            <button
              key={`${item.kind}:${item.id}`}
              id={`quick-switch-${index}`}
              type="button"
              role="option"
              aria-selected={index === cursor}
              data-index={index}
              className={index === cursor ? `${s.row} ${s.rowActive}` : s.row}
              onMouseMove={() => setCursor(index)}
              onClick={() => open(item)}
            >
              <Icon size={16} className={s.icon} />
              <span className={s.title}>{item.title}</span>
              <span className={s.hint}>{item.hint}</span>
            </button>
          );
        })}
        {shown.length === 0 && <p className={c.hint}>Ничего не нашлось</p>}
      </div>
      <p className={s.keys}>↑↓ — выбрать · Enter — открыть · Esc — закрыть</p>
    </Dialog>
  );
}

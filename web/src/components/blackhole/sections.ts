import { FileClock, Flag, LayoutDashboard, LifeBuoy, Megaphone, MessageSquareQuote, Music, Server, Star, UsersRound } from "lucide-react";
import type { AdminStats } from "../../api/admin";

export type HoleSection =
  | "overview" | "users" | "stars" | "reports" | "tickets" | "news" | "auth" | "phrases" | "sounds" | "settings";

interface HoleInfo {
  id: HoleSection;
  title: string;
  Icon: typeof Star;
}

/** Разделы «Чёрной дыры» по группам: что ждёт ответа, кто на ресурсе и как он настроен. */
export const HOLE_GROUPS: { title: string; sections: HoleInfo[] }[] = [
  {
    title: "Ждут вас",
    sections: [
      { id: "overview", title: "Обзор", Icon: LayoutDashboard },
      { id: "tickets", title: "Обращения", Icon: LifeBuoy },
      { id: "reports", title: "Жалобы", Icon: Flag },
      { id: "news", title: "Новости", Icon: Megaphone },
    ],
  },
  {
    title: "Люди и Звёзды",
    sections: [
      { id: "users", title: "Пользователи", Icon: UsersRound },
      { id: "stars", title: "Звёзды", Icon: Star },
      { id: "auth", title: "Входы", Icon: FileClock },
    ],
  },
  {
    title: "Ресурс",
    sections: [
      { id: "phrases", title: "Фразы Телескопа", Icon: MessageSquareQuote },
      { id: "sounds", title: "Звуки созвона", Icon: Music },
      { id: "settings", title: "Настройки сервера", Icon: Server },
    ],
  },
];

const ALL = HOLE_GROUPS.flatMap((group) => group.sections);

export const holeSection = (id: HoleSection): HoleInfo => ALL.find((section) => section.id === id)!;

/** Сколько ждёт в разделе и есть ли новое: у обращений число — очередь, а новое — непрочитанное командой. */
export function waiting(id: HoleSection, stats: AdminStats | null): { count: number; fresh: boolean } {
  if (id === "reports") return { count: stats?.open_reports ?? 0, fresh: !!stats?.open_reports };
  if (id === "tickets") return { count: stats?.queued_tickets ?? 0, fresh: !!stats?.unread_tickets };
  if (id === "news") return { count: stats?.news_drafts ?? 0, fresh: !!stats?.news_drafts };
  return { count: 0, fresh: false };
}

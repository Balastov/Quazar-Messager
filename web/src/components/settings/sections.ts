import { Bell, Bot, CircleDot, EyeOff, GraduationCap, Headphones, Info, KeyRound, Lock, MessagesSquare, MonitorSmartphone, Palette, Star, UserRound } from "lucide-react";
import type { SettingsSection } from "../../store/ui";

export interface SectionInfo {
  id: SettingsSection;
  title: string;
  /** Что внутри — подпись в списке разделов. */
  subtitle: string;
  Icon: typeof Bell;
}

export interface SectionGroup {
  title: string;
  sections: SectionInfo[];
}

/**
 * Разделы по группам с заголовками, как в Telegram и iOS. Порядок постоянный: «Обучение» не
 * прыгает наверх, а, пока не пройдено, выделяется зелёной рамкой на своём месте.
 */
export const SETTINGS_GROUPS: SectionGroup[] = [
  {
    title: "Я",
    sections: [
      { id: "profile", title: "Профиль", subtitle: "Фото, имя, никнейм, почта", Icon: UserRound },
      { id: "status", title: "Статус и присутствие", subtitle: "Статус, «Не беспокоить», «отошёл», игры, рабочее время", Icon: CircleDot },
    ],
  },
  {
    title: "Общение",
    sections: [
      { id: "notifications", title: "Уведомления", subtitle: "О сообщениях, звук сообщений", Icon: Bell },
      { id: "calls", title: "Звук и звонки", subtitle: "Шумоподавление, микрофон, динамики, горячие клавиши, звуки Созвездия", Icon: Headphones },
      { id: "chats", title: "Чаты и контакты", subtitle: "Контакты из телефона, ссылки на Quazar", Icon: MessagesSquare },
    ],
  },
  {
    title: "Вид",
    sections: [{ id: "appearance", title: "Оформление", subtitle: "Тема, размер текста, фон", Icon: Palette }],
  },
  {
    title: "Защита",
    sections: [
      { id: "account", title: "Вход в аккаунт", subtitle: "Телефон, пароль, Яндекс ID, Face ID, выход", Icon: KeyRound },
      { id: "devices", title: "Устройства", subtitle: "Подключить телефон или компьютер, сеансы", Icon: MonitorSmartphone },
      { id: "privacy", title: "Конфиденциальность", subtitle: "Номер телефона, превью ссылок", Icon: EyeOff },
      { id: "security", title: "Шифрование", subtitle: "Переписка на устройстве, пароль для восстановления", Icon: Lock },
    ],
  },
  {
    title: "Ещё",
    sections: [
      { id: "premium", title: "Quazar Premium", subtitle: "Больше Звёзд, значок у имени", Icon: Star },
      { id: "agents", title: "AI-агенты", subtitle: "Claude, ChatGPT: брони, задачи, итоги встреч", Icon: Bot },
      { id: "learning", title: "Обучение и справка", subtitle: "Подсказки: где что находится и как работает", Icon: GraduationCap },
      { id: "about", title: "Помощь и о приложении", subtitle: "Quazar на телефон, проверка связи, обратная связь, версия", Icon: Info },
    ],
  },
];

export const SETTINGS_SECTIONS: SectionInfo[] = SETTINGS_GROUPS.flatMap((group) => group.sections);

export function sectionInfo(id: SettingsSection | null): SectionInfo | undefined {
  return SETTINGS_SECTIONS.find((section) => section.id === id);
}

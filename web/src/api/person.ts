import { http } from "./client";
import type { GuestKey } from "./guestChat";
import type { BoardItem, BoardItemBody } from "./roomActivities";

/** Страница ученика «Путеводной»: всё, что можно по личной ссылке (сервер — backend/app/api/guide_person.py). */
export interface PersonInfo {
  star_name: string;
  teacher_name: string;
  /** Ссылку ещё никто не открывал: это устройство запомнят без вопросов. */
  fresh: boolean;
}

export interface PersonRoom {
  channel_id: string;
  others: string[];
  starts_at: string | null;
  ends_at: string | null;
}

export interface PersonState {
  /** Ссылка этого устройства: учитель мог решить, что по чужой пришёл другой человек, — тогда она своя. */
  code: string;
  star_name: string;
  teacher_name: string;
  approved: boolean;
  name: string;
  rooms: PersonRoom[];
  status: "idle" | "waiting" | "admitted" | "inside" | "refused";
  channel_id: string | null;
  /** Учитель сейчас на другой встрече. */
  busy: boolean;
}

const base = (code: string) => `/person/${encodeURIComponent(code)}`;
const data = <T,>(r: { data: T }) => r.data;

export const personApi = {
  info: (code: string) => http.get<PersonInfo>(base(code)).then(data),
  open: (code: string, name: string) => http.post<GuestKey>(`${base(code)}/device`, { name }).then(data),
  state: (code: string, me: GuestKey) => http.post<PersonState>(`${base(code)}/state`, me).then(data),
  knock: (code: string, me: GuestKey, channelId: string | null) =>
    http.post<PersonState>(`${base(code)}/knock`, { ...me, channel_id: channelId }).then(data),
  leave: (code: string, me: GuestKey) => http.post<void>(`${base(code)}/leave`, me).then(() => {}),
  /** Страницу закрывают: обычный запрос браузер уже не дождётся. */
  leaveNow: (code: string, me: GuestKey) =>
    void navigator.sendBeacon?.(`${http.defaults.baseURL ?? ""}${base(code)}/leave`, new Blob([JSON.stringify(me)], { type: "application/json" })),
  board: (code: string, me: GuestKey, channelId: string) =>
    http.post<{ items: BoardItem[]; editable: boolean }>(`${base(code)}/board`, { ...me, channel_id: channelId }).then(data),
  putItem: (code: string, me: GuestKey, channelId: string, id: string, item: BoardItemBody) =>
    http.put<BoardItem>(`${base(code)}/board/${id}`, { ...me, channel_id: channelId, item }).then(data),
  deleteItem: (code: string, me: GuestKey, channelId: string, item: BoardItem) =>
    http.post(`${base(code)}/board/${item.id}/delete`, { ...me, channel_id: channelId, revision: item.revision }).then(() => {}),
};

const storageKey = (code: string) => `quazar-visit:${code}`;

/** Ключ этого устройства: без него по той же ссылке пускает только учитель. */
export function savedKey(code: string): GuestKey | null {
  try {
    const key = JSON.parse(localStorage.getItem(storageKey(code)) ?? "null");
    return typeof key?.identity === "string" && typeof key?.secret === "string" ? { identity: key.identity, secret: key.secret } : null;
  } catch {
    return null;
  }
}

export function saveKey(code: string, key: GuestKey | null): void {
  try {
    if (key) localStorage.setItem(storageKey(code), JSON.stringify(key));
    else localStorage.removeItem(storageKey(code));
  } catch {
    // Приватный режим — узнаем человека, пока открыта страница.
  }
}

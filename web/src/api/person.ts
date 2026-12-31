import { http } from "./client";
import type { GuestKey } from "./guestChat";
import type { BoardItem, BoardItemBody } from "./roomActivities";

/** Страница ученика «Путеводной»: всё, что можно по ссылке Звезды, одной на всех (сервер — backend/app/api/guide_person.py). */
export interface PersonInfo {
  star_name: string;
  teacher_name: string;
  star_id: string;
  /** Ключа на странице нет, но сервер узнал аккаунт или браузер: «Вы Соня?» */
  known_as: string | null;
}

export interface PersonRoom {
  channel_id: string;
  others: string[];
  starts_at: string | null;
  ends_at: string | null;
}

export interface PersonState {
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
  /** other — «Это не я»: не узнавать ни по аккаунту, ни по браузеру. */
  open: (code: string, name: string, other: boolean) => http.post<GuestKey>(`${base(code)}/device`, { name, other }).then(data),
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

/** Кто приходил с этого устройства: на общем планшете — несколько человек. Последний — первым. */
export interface Profile extends GuestKey {
  name: string;
}

const MAX_PROFILES = 6;
// По Звезде, а не по коду: ссылку могут заменить.
const storageKey = (starId: string) => `quazar-visit:${starId}`;

export function savedProfiles(starId: string): Profile[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(storageKey(starId)) ?? "[]");
    return Array.isArray(list) ? list.filter((p) => [p?.identity, p?.secret, p?.name].every((v) => typeof v === "string")) : [];
  } catch {
    return [];
  }
}

function store(starId: string, list: Profile[]): void {
  try {
    localStorage.setItem(storageKey(starId), JSON.stringify(list.slice(0, MAX_PROFILES)));
  } catch {
    // Приватный режим — узнаем человека, пока открыта страница.
  }
}

export const saveProfile = (starId: string, { identity, secret, name }: Profile) =>
  store(starId, [{ identity, secret, name }, ...savedProfiles(starId).filter((p) => p.identity !== identity)]);
export const dropProfile = (starId: string, identity: string) =>
  store(starId, savedProfiles(starId).filter((p) => p.identity !== identity));

/** «Да, это я» — до закрытия вкладки: обновление страницы посреди урока не переспрашивает. */
export function confirmed(starId: string, identity?: string | null): string | null {
  try {
    if (identity) sessionStorage.setItem(storageKey(starId), identity);
    else if (identity === null) sessionStorage.removeItem(storageKey(starId));
    return sessionStorage.getItem(storageKey(starId));
  } catch {
    return identity ?? null;
  }
}

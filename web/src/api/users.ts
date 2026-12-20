import { http } from "./client";
import type { WorkSchedule } from "./stars";
import type { User } from "./types";
import { compareUsers } from "../utils/profile";

export interface ManualStatusBody {
  kind: "meeting" | "dnd" | null;
  /** ISO; null — пока не сниму. */
  until: string | null;
}

export const usersApi = {
  /** «На встрече» / «Не беспокоить» с таймером; kind=null — снять. */
  setStatus: (body: ManualStatusBody) => http.put("/users/me/status", body).then((r) => r.data),
  me: () => http.get<User>("/users/me").then((r) => r.data),
  /** Профиль другого человека: номер — только если он не скрыт. */
  get: (userId: string) => http.get<User>(`/users/${encodeURIComponent(userId)}`).then((r) => r.data),
  /** Никнейм, почта, имя, фамилия; не присланное не меняется, "" — убрать. */
  updateMe: (body: Partial<Pick<User, "username" | "email" | "first_name" | "last_name" | "phone_discoverable" | "theme" | "theme_mode" | "theme_light" | "theme_dark">>) =>
    http.patch<User>("/users/me", body).then((r) => r.data),
  /** Свой статус: значок, текст, «до»; пустые значок и текст — снять (ответ null). */
  setCustomStatus: (body: { icon: string | null; text: string; until: string | null }) =>
    http
      .put<{ icon: string | null; text: string; until: string | null } | null>("/users/me/custom-status", body)
      .then((r) => r.data),

  search: (q: string) =>
    http.get<User[]>("/users/search", { params: { q } }).then((r) => [...r.data].sort(compareUsers)),

  uploadAvatar: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return http.post<User>("/users/me/avatar", form).then((r) => r.data);
  },

  removeAvatar: () => http.delete<User>("/users/me/avatar").then((r) => r.data),

  /** Личный фон приложения; виден только самому пользователю. */
  background: () =>
    http.get<{ background_url: string | null }>("/users/me/background").then((r) => r.data),

  uploadBackground: (file: Blob) => {
    const form = new FormData();
    form.append("file", file, "background");
    return http
      .post<{ background_url: string | null }>("/users/me/background", form)
      .then((r) => r.data);
  },

  removeBackground: () =>
    http.delete<{ background_url: string | null }>("/users/me/background").then((r) => r.data),

  blocks: () => http.get<User[]>("/users/me/blocks").then((r) => [...r.data].sort(compareUsers)),
  /** Кого и в чём я заблокировал. */
  blockDetails: () => http.get<(BlockFlags & { user: User })[]>("/users/me/blocks/details").then((r) => r.data),
  /** Ставит части блокировки целиком; без flags — полная. */
  block: (userId: string, flags?: BlockFlags) => http.put(`/users/${userId}/block`, flags),
  unblock: (userId: string) => http.delete(`/users/${userId}/block`),
  /** Свой рабочий график для всех Звёзд; null — как в Звезде. */
  workSchedule: () =>
    http.get<{ schedule: WorkSchedule | null }>("/users/me/work-schedule").then((r) => r.data.schedule),
  setWorkSchedule: (schedule: WorkSchedule | null) => http.put("/users/me/work-schedule", { schedule }),
  report: (userId: string, body: ReportBody) =>
    http.post<{ id: string }>(`/users/${userId}/report`, body).then((r) => r.data),
};

/** Части блокировки: звонки, личные сообщения, Спутники, Планеты/Комнаты. */
export type BlockScope = "calls" | "dm" | "satellites" | "rooms";

/** full — полная: все части стоят, по одной их не снять. */
export type BlockFlags = Record<BlockScope, boolean> & { full: boolean };

export type ReportReason = "spam" | "abuse" | "fraud" | "other";

export interface ReportBody {
  reason: ReportReason;
  comment?: string;
  chat_id?: string;
  /** Последние сообщения, расшифрованные здесь, — только с согласия. */
  evidence?: { sender: "me" | "them"; at: string; text: string }[];
  block?: boolean;
}

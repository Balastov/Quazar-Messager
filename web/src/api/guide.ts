import { http } from "./client";

/** «Путеводная»: ученики, их личные ссылки и Очередь (сервер — backend/app/api/guide.py). */
export interface GuidePerson {
  id: string;
  name: string;
  code: string;
  /** Ссылку уже открывали. */
  opened: boolean;
  /** Видит всю историю Комнаты; нет — только со своего прихода. */
  history: boolean;
}

export interface GuideRoom {
  channel_id: string;
  people: GuidePerson[];
  next_meeting: { id: string; title: string; starts_at: string; ends_at: string } | null;
}

/** schedule — по графику; returning — вернулся на идущую встречу; again — встреча уже была; early — не по графику. */
export type QueueReason = "schedule" | "returning" | "again" | "early";

export interface QueueEntry {
  id: string;
  name: string;
  channel_id: string;
  /** Свой в этой Комнате и на знакомом устройстве; нет — решает учитель. */
  known: boolean;
  /** Пришёл по чужой личной ссылке с нового устройства: чья она. */
  link_of: string | null;
  reason: QueueReason;
  since: string;
  starts_at: string | null;
}

export interface GuideState {
  rooms: GuideRoom[];
  queue: QueueEntry[];
  next_id: string | null;
}

/** same — тот, чья ссылка; one — на эту встречу; now — отныне; all — и вся история; new — отдельная Комната; no — не впускать. */
export type QueueChoice = "same" | "one" | "now" | "all" | "new" | "no";

const base = (starId: string) => `/stars/${starId}/guide`;
const data = <T,>(r: { data: T }) => r.data;

export const guideApi = {
  get: (starId: string) => http.get<GuideState>(base(starId)).then(data),
  addRoom: (starId: string, names: string[]) => http.post<GuideRoom>(`${base(starId)}/rooms`, { names }).then(data),
  addPerson: (starId: string, channelId: string, body: { name?: string; person_id?: string; history: boolean }) =>
    http.post<GuideState>(`${base(starId)}/rooms/${channelId}/people`, body).then(data),
  renamePerson: (starId: string, personId: string, name: string) =>
    http.patch<GuideState>(`${base(starId)}/people/${personId}`, { name }).then(data),
  replaceLink: (starId: string, personId: string) => http.post<GuideState>(`${base(starId)}/people/${personId}/link`).then(data),
  removePerson: (starId: string, channelId: string, personId: string) =>
    http.delete<GuideState>(`${base(starId)}/rooms/${channelId}/people/${personId}`).then(data),
  enter: (starId: string, channelId: string) => http.post<GuideState>(`${base(starId)}/enter`, { channel_id: channelId }).then(data),
  end: (starId: string, channelId: string) => http.post<GuideState>(`${base(starId)}/end`, { channel_id: channelId }).then(data),
  decide: (starId: string, entryId: string, choice: QueueChoice) =>
    http.post<GuideState & { channel_id: string | null }>(`${base(starId)}/queue/${entryId}/decide`, { choice }).then(data),
};

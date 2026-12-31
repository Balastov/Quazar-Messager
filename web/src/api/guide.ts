import { http } from "./client";

/** «Путеводная»: ученики, ссылка Звезды и Очередь (сервер — backend/app/api/guide.py). */
export interface GuideDevice {
  id: string;
  /** Как человек представился и с чего пришёл: «Соня», «Safari · iPhone». */
  guest_name: string;
  label: string;
  /** Узнаём по аккаунту Quazar, а не только этот браузер. */
  account: boolean;
  since: string;
}

export interface GuidePerson {
  id: string;
  name: string;
  /** Пусто — ещё не приходил. */
  devices: GuideDevice[];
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
  /** Пусто — незнакомое устройство: учитель решает, кто это и куда его. */
  channel_id: string | null;
  /** Свой в этой Комнате и на знакомом устройстве; нет — решает учитель. */
  known: boolean;
  reason: QueueReason;
  since: string;
  starts_at: string | null;
}

export interface GuideState {
  /** Одна ссылка на всех учеников. */
  code: string;
  rooms: GuideRoom[];
  queue: QueueEntry[];
  next_id: string | null;
}

/** Кто это и куда: same — ученик person_id, pupil — новый ученик; в Комнату channel_id: one — на эту встречу,
 *  now — отныне, all — и вся история, new — отдельная Комната на всех; no — не впускать. */
export type QueueDecision =
  | { choice: "same"; person_id: string }
  | { choice: "pupil" | "no" }
  | { choice: "one" | "now" | "all" | "new"; channel_id: string };

/** Перевод Рабочей Звезды в «Путеводную» (сервер — backend/app/api/guide_convert.py). */
export interface ConvertPlan {
  teacher_id: string;
  teacher_name: string;
  business: boolean;
  members: { user_id: string; name: string; username: string | null; role: string }[];
  channels: {
    id: string; name: string; kind: string; messages: number;
    /** Кто из участников писал; others — и те, кого среди них уже нет. */
    authors: string[]; others: boolean;
  }[];
  lobbies: number;
  tasks: number;
  recordings: number;
  bots: number;
  guest_links: number;
}

export interface ConvertPupil {
  user_id: string;
  name: string;
  /** null — новая пустая Комната. */
  channel_id: string | null;
  history: boolean;
}

const base = (starId: string) => `/stars/${starId}/guide`;
const data = <T,>(r: { data: T }) => r.data;

export const guideApi = {
  convertPlan: (starId: string) => http.get<ConvertPlan>(`/stars/${starId}/to-guide`).then(data),
  convert: (starId: string, pupils: ConvertPupil[]) => http.post(`/stars/${starId}/to-guide`, { pupils }).then(() => {}),
  get: (starId: string) => http.get<GuideState>(base(starId)).then(data),
  addRoom: (starId: string, names: string[]) => http.post<GuideRoom>(`${base(starId)}/rooms`, { names }).then(data),
  addPerson: (starId: string, channelId: string, body: { name?: string; person_id?: string; history: boolean }) =>
    http.post<GuideState>(`${base(starId)}/rooms/${channelId}/people`, body).then(data),
  renamePerson: (starId: string, personId: string, name: string) =>
    http.patch<GuideState>(`${base(starId)}/people/${personId}`, { name }).then(data),
  replaceLink: (starId: string) => http.post<GuideState>(`${base(starId)}/link`).then(data),
  unlink: (starId: string, deviceId: string) => http.delete<GuideState>(`${base(starId)}/devices/${deviceId}`).then(data),
  removePerson: (starId: string, channelId: string, personId: string) =>
    http.delete<GuideState>(`${base(starId)}/rooms/${channelId}/people/${personId}`).then(data),
  enter: (starId: string, channelId: string) => http.post<GuideState>(`${base(starId)}/enter`, { channel_id: channelId }).then(data),
  end: (starId: string, channelId: string) => http.post<GuideState>(`${base(starId)}/end`, { channel_id: channelId }).then(data),
  decide: (starId: string, entryId: string, decision: QueueDecision) =>
    http.post<GuideState & { channel_id: string | null }>(`${base(starId)}/queue/${entryId}/decide`, decision).then(data),
};

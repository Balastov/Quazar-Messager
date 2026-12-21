import { http } from "./client";
import type { BitrixStatus, TaskStatus } from "./starTasks";

export interface RecapAction {
  id: string;
  title: string;
  assignee_id: string | null;
  due_on: string | null;
  task_id: string | null;
}

export interface MeetingRecapDraft {
  title: string;
  decisions: string;
  actions: RecapAction[];
}

export interface MeetingRecap extends MeetingRecapDraft {
  version: number;
  published_version: number | null;
  published_channel_id: string | null;
  published_message_id: string | null;
}

export interface AiRecapDraft {
  enabled: boolean;
  /** Есть готовая расшифровка, по которой AI может подготовить черновик. */
  available: boolean;
  status: "idle" | "queued" | "running" | "ready" | "failed";
  source: "speakers" | "mixed" | null;
  draft: MeetingRecapDraft | null;
  error: string | null;
}

export interface RecapTaskBitrix {
  status: BitrixStatus;
  url: string | null;
}

interface MeetingRecapView {
  can_edit: boolean;
  /** Закрытая встреча и могу ли я её закрыть или открыть. */
  hidden: boolean;
  can_hide: boolean;
  /** Комната встречи: итоги можно опубликовать в её Спутник. */
  room_id: string | null;
  recap: MeetingRecap | null;
  task_statuses: Record<string, TaskStatus>;
  /** Задачи Б24 по поручениям: статус выгрузки и ссылка, когда задача создана. */
  task_bitrix?: Record<string, RecapTaskBitrix>;
  default_title: string;
  starts_at: string | null;
  ends_at: string | null;
}

interface MeetingSlot {
  id: string;
  title: string;
  starts_at: string | null;
  ends_at: string | null;
}

export interface RoomRecapItem extends MeetingSlot {
  created_at: string;
  hidden?: boolean;
  /** Закрытые итоги, которые мне не видны: открыть нельзя. */
  locked?: boolean;
}

interface RoomRecapPage {
  items: RoomRecapItem[];
  bookings: MeetingSlot[];
  has_more: boolean;
}

const roomBase = (starId: string, roomId: string) => `/stars/${starId}/rooms/${roomId}/recaps`;
const base = (starId: string, recapId: string, roomId?: string) =>
  roomId ? `${roomBase(starId, roomId)}/${recapId}` : `/stars/${starId}/recordings/${recapId}/recap`;

export const meetingRecapsApi = {
  listRoom: (starId: string, roomId: string, last?: RoomRecapItem) =>
    http.get<RoomRecapPage>(roomBase(starId, roomId), {
      params: { before: last?.created_at, before_id: last?.id },
    }).then((response) => response.data),
  get: (starId: string, recapId: string, roomId?: string) =>
    http.get<MeetingRecapView>(base(starId, recapId, roomId)).then((response) => response.data),
  /** hidden — только у итогов комнаты без записи (закрытость записи меняет starsApi.setRecordingHidden). */
  save: (starId: string, recapId: string, draft: MeetingRecapDraft, version: number, roomId?: string, hidden?: boolean) =>
    http.put<MeetingRecap>(base(starId, recapId, roomId), {
      version, title: draft.title, decisions: draft.decisions, hidden: roomId ? hidden : undefined,
      actions: draft.actions.map(({ id, title, assignee_id, due_on }) => ({ id, title, assignee_id, due_on })),
    }).then((response) => response.data),
  createTask: (starId: string, recapId: string, actionId: string, version: number, roomId?: string) =>
    http.post<MeetingRecap>(`${base(starId, recapId, roomId)}/actions/${actionId}/task`, { version }).then((response) => response.data),
  aiDraft: (starId: string, recordingId: string) =>
    http.get<AiRecapDraft>(`${base(starId, recordingId)}/draft`).then((response) => response.data),
  requestAiDraft: (starId: string, recordingId: string) =>
    http.post<AiRecapDraft>(`${base(starId, recordingId)}/draft`, null,
      { headers: { "X-Recap-Consent": "cloudflare" } }).then((response) => response.data),
  publish: (starId: string, recapId: string, channelId: string, version: number, roomId?: string) =>
    http.post<MeetingRecap>(`${base(starId, recapId, roomId)}/publish`, { channel_id: channelId, version }).then((response) => response.data),
};

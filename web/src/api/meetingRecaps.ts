import { http } from "./client";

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

interface MeetingRecapView {
  can_edit: boolean;
  recap: MeetingRecap | null;
}

const base = (starId: string, recordingId: string) => `/stars/${starId}/recordings/${recordingId}/recap`;

export const meetingRecapsApi = {
  get: (starId: string, recordingId: string) =>
    http.get<MeetingRecapView>(base(starId, recordingId)).then((response) => response.data),
  save: (starId: string, recordingId: string, draft: MeetingRecapDraft, version: number) =>
    http.put<MeetingRecap>(base(starId, recordingId), {
      version, title: draft.title, decisions: draft.decisions,
      actions: draft.actions.map(({ id, title, assignee_id, due_on }) => ({ id, title, assignee_id, due_on })),
    }).then((response) => response.data),
  createTask: (starId: string, recordingId: string, actionId: string, version: number) =>
    http.post<MeetingRecap>(`${base(starId, recordingId)}/actions/${actionId}/task`, { version }).then((response) => response.data),
  publish: (starId: string, recordingId: string, channelId: string, version: number) =>
    http.post<MeetingRecap>(`${base(starId, recordingId)}/publish`, { channel_id: channelId, version }).then((response) => response.data),
};

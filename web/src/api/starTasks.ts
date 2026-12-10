import { http } from "./client";

export type TaskStatus = "open" | "in_progress" | "done";
export type BitrixStatus = "queued" | "sending" | "sent" | "failed";

export interface TaskFields {
  title: string;
  assignee_id: string | null;
  due_on: string | null;
  status: TaskStatus;
}

export interface StarTask extends TaskFields {
  id: string;
  star_id: string;
  channel_id: string | null;
  source_message_id: string | null;
  source_thread_id: string | null;
  created_by: string | null;
  created_at: string;
  bitrix_status?: BitrixStatus | null;
  bitrix_url?: string | null;
  bitrix_error?: string | null;
}

interface TaskPage {
  items: StarTask[];
  has_more: boolean;
}

export interface AssignedTask extends Pick<StarTask, "id" | "star_id" | "title" | "status" | "due_on" | "bitrix_status"> {
  star_name: string;
}

interface AssignedTaskPage {
  items: AssignedTask[];
  has_more: boolean;
}

interface CreateTask extends Omit<TaskFields, "status"> {
  request_id: string;
  channel_id: string | null;
  source_message_id: string | null;
}

const base = (starId: string) => `/stars/${starId}/tasks`;

export const starTasksApi = {
  mine: (includeDone: boolean, last?: AssignedTask) => http.get<AssignedTaskPage>("/users/me/tasks", {
    params: { include_done: includeDone, before_due: last?.due_on, before_id: last?.id },
  }).then((response) => response.data),
  list: (
    starId: string,
    filters: { mine: boolean; status?: TaskStatus; channel_id?: string },
    cursor?: Pick<StarTask, "id" | "created_at">,
  ) => http.get<TaskPage>(base(starId), {
    params: { ...filters, before: cursor?.created_at, before_id: cursor?.id },
  }).then((response) => response.data),
  get: (starId: string, id: string) =>
    http.get<StarTask>(`${base(starId)}/${id}`).then((response) => response.data),
  create: (starId: string, body: CreateTask) =>
    http.post<StarTask>(base(starId), body).then((response) => response.data),
  update: (starId: string, id: string, changes: Partial<TaskFields>) =>
    http.patch<StarTask>(`${base(starId)}/${id}`, changes).then((response) => response.data),
};

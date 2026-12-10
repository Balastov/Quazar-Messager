import { http } from "./client";

export interface BitrixTaskSettings {
  portal: string;
  project_url: string;
  responsible_url: string;
  enabled: boolean;
  webhook_saved: boolean;
  revision: number;
}

type SettingsInput = Omit<BitrixTaskSettings, "webhook_saved"> & { webhook: string | null };
const path = (starId: string) => `/stars/${starId}/integrations/bitrix-tasks`;

export const bitrixTasksApi = {
  get: (starId: string) => http.get<BitrixTaskSettings | null>(path(starId)).then((response) => response.data),
  save: (starId: string, value: SettingsInput) =>
    http.put<BitrixTaskSettings>(path(starId), value).then((response) => response.data),
};

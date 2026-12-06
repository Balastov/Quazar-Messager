/**
 * «Прочитали N из M» под своими сообщениями в Спутниках. Сервер отдаёт отметки «прочитано до» всех,
 * кто видит канал (GET …/reads), и присылает их изменения пачками (star_channel_reads). Сообщение
 * прочитано человеком, если его отметка не раньше времени сообщения.
 */
import { create } from "zustand";
import { starsApi, type StarEvent } from "../api/stars";
import { socket } from "../ws/socket";
import { useAuthStore } from "./auth";

export interface ChannelReads {
  audience: string[];
  marks: Record<string, string>;
}

interface StarReadsState {
  byChannel: Record<string, ChannelReads>;
  load: (starId: string, channelId: string) => Promise<void>;
  apply: (channelId: string, marks: Record<string, string>) => void;
  reset: () => void;
}

const later = (a: string | undefined, b: string) => (!a || Date.parse(b) > Date.parse(a) ? b : a);

export const useStarReadsStore = create<StarReadsState>((set, get) => ({
  byChannel: {},
  load: async (starId, channelId) => {
    const reads = await starsApi.channelReads(starId, channelId);
    // Пока грузили, могли прийти более свежие отметки — берём позднюю.
    const known = get().byChannel[channelId]?.marks ?? {};
    const marks = { ...reads.marks };
    for (const [uid, at] of Object.entries(known)) marks[uid] = later(marks[uid], at);
    set((st) => ({ byChannel: { ...st.byChannel, [channelId]: { audience: reads.audience, marks } } }));
  },
  apply: (channelId, incoming) => {
    const current = get().byChannel[channelId];
    if (!current) return; // канал не открыт — отметки возьмём при открытии
    const marks = { ...current.marks };
    for (const [uid, at] of Object.entries(incoming)) marks[uid] = later(marks[uid], at);
    set((st) => ({ byChannel: { ...st.byChannel, [channelId]: { ...current, marks } } }));
  },
  reset: () => set({ byChannel: {} }),
}));

/** Сколько прочитали сообщение (без автора) и из скольких могут. null — данных нет. */
export function readCount(
  reads: ChannelReads | undefined,
  message: { created_at: string; sender?: { id: string } | null },
): { read: number; total: number } | null {
  if (!reads) return null;
  const at = Date.parse(message.created_at);
  const author = message.sender?.id;
  let read = 0;
  let total = 0;
  for (const uid of reads.audience) {
    if (uid === author) continue;
    total++;
    const mark = reads.marks[uid];
    if (mark && Date.parse(mark) >= at) read++;
  }
  return { read, total };
}

socket.on((event) => {
  if (event.type !== "star_channel_reads") return;
  const { channel_id, marks } = event as Extract<StarEvent, { type: "star_channel_reads" }>;
  useStarReadsStore.getState().apply(channel_id, marks);
});

// Другой аккаунт — чужие отметки не нужны.
useAuthStore.subscribe((st, prev) => {
  if (st.user?.id !== prev.user?.id) useStarReadsStore.getState().reset();
});

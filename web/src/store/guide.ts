import { create } from "zustand";
import { guideApi, type GuideState, type QueueDecision, type QueueEntry } from "../api/guide";
import { playStarSound } from "../sounds/starSounds";
import { useCallStore } from "./call";
import { useStarsStore } from "./stars";
import { useVoiceStore } from "./voice";

interface GuideStore {
  /** star_id → ученики и Очередь. */
  byStar: Record<string, GuideState>;
  load: (starId: string) => Promise<void>;
  /** Ответ сервера на действие в «Кабинете»: он всегда приносит новое состояние. */
  apply: (starId: string, state: GuideState) => void;
  /** Учитель идёт в Комнату: прежняя встреча кончается, ждущие эту Комнату входят. */
  enter: (starId: string, channelId: string) => Promise<void>;
  /** «Закончить встречу»: ученики выходят, учитель тоже. */
  end: (starId: string, channelId: string) => Promise<void>;
  decide: (starId: string, entry: QueueEntry, decision: QueueDecision) => Promise<void>;
}

/** Кто новый в Очереди: о нём — стук. В первый раз (nothing before) молчим. */
export function newcomers(before: GuideState | undefined, after: GuideState): QueueEntry[] {
  if (!before) return [];
  const known = new Set(before.queue.map((q) => q.id));
  return after.queue.filter((q) => !known.has(q.id));
}

export const useGuideStore = create<GuideStore>((set, get) => ({
  byStar: {},

  load: async (starId) => {
    get().apply(starId, await guideApi.get(starId));
  },

  apply: (starId, { code, rooms, queue, next_id }) => {
    const state = { code, rooms, queue, next_id };
    if (newcomers(get().byStar[starId], state).length) void playStarSound("knock");
    set((s) => ({ byStar: { ...s.byStar, [starId]: state } }));
  },

  enter: async (starId, channelId) => {
    const call = useCallStore.getState().phase;
    if (call !== "idle" && call !== "ended") throw new Error("Сначала завершите личный звонок");
    get().apply(starId, await guideApi.enter(starId, channelId));
    const stars = useStarsStore.getState();
    stars.setView(starId, "channel");
    void stars.selectChannel(channelId);
    stars.setMobileChannelOpen(true);
    await useVoiceStore.getState().join(starId, channelId);
  },

  end: async (starId, channelId) => {
    try {
      get().apply(starId, await guideApi.end(starId, channelId));
    } finally {
      await useVoiceStore.getState().leave();
    }
  },

  decide: async (starId, entry, decision) => {
    const out = await guideApi.decide(starId, entry.id, decision);
    get().apply(starId, out);
    if (decision.choice === "pupil") await useStarsStore.getState().refreshStar(starId);
    if (out.channel_id) {
      // «Новая Комната»: о ней могло ещё не прийти событие.
      await useStarsStore.getState().refreshStar(starId);
      await get().enter(starId, out.channel_id);
    }
  },
}));

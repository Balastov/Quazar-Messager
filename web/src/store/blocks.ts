import { create } from "zustand";
import { usersApi, type BlockFlags, type BlockScope, type ReportBody } from "../api/users";
import { socket } from "../ws/socket";

export type { BlockFlags, BlockScope } from "../api/users";

/** Части блокировки по порядку — так они идут в окне блокировки. */
export const BLOCK_SCOPES: BlockScope[] = ["calls", "dm", "satellites", "rooms"];

export const NO_BLOCK: BlockFlags = { full: false, calls: false, dm: false, satellites: false, rooms: false };
export const FULL_BLOCK: BlockFlags = { full: true, calls: true, dm: true, satellites: true, rooms: true };

/** Полная — все части сразу; хоть одна часть — человек заблокирован. */
export function normalizeBlock(flags: BlockFlags): BlockFlags {
  return flags.full ? FULL_BLOCK : { ...flags, full: false };
}

export function isAnyBlock(flags: BlockFlags | undefined): boolean {
  return !!flags && BLOCK_SCOPES.some((scope) => flags[scope]);
}

/**
 * Кого и в чём я заблокировал. Заблокированный об этом не узнаёт: его сообщения до меня
 * просто не доходят, звонки выглядят для него как «не в сети», в Спутниках и Планетах
 * его сообщения у меня свёрнуты, а голос и экран — без звука.
 */
interface BlocksState {
  /** Заблокированные хоть в чём-то. */
  ids: string[];
  byUser: Record<string, BlockFlags>;
  loaded: boolean;
  load: () => Promise<void>;
  /** Ставит части целиком: что не отмечено — снимается; ничего — разблокировать. */
  setBlock: (userId: string, flags: BlockFlags) => Promise<void>;
  block: (userId: string) => Promise<void>;
  unblock: (userId: string) => Promise<void>;
  report: (userId: string, body: ReportBody) => Promise<void>;
}

export const useBlocksStore = create<BlocksState>((set) => {
  const apply = (userId: string, flags: BlockFlags) =>
    set((s) => {
      const byUser = { ...s.byUser };
      if (isAnyBlock(flags)) byUser[userId] = normalizeBlock(flags);
      else delete byUser[userId];
      return { byUser, ids: Object.keys(byUser) };
    });

  socket.on((event) => {
    if (event.type !== "blocks_changed") return;
    // Старый сервер присылал только blocked — тогда это прежняя блокировка лички и звонков.
    const flags: BlockFlags =
      event.calls === undefined
        ? event.blocked
          ? { ...NO_BLOCK, calls: true, dm: true }
          : NO_BLOCK
        : { full: !!event.full, calls: !!event.calls, dm: !!event.dm, satellites: !!event.satellites, rooms: !!event.rooms };
    apply(event.user_id, flags);
  });

  return {
    ids: [],
    byUser: {},
    loaded: false,

    load: async () => {
      const rows = await usersApi.blockDetails();
      const byUser: Record<string, BlockFlags> = {};
      for (const { user, ...flags } of rows) byUser[user.id] = normalizeBlock(flags);
      set({ byUser, ids: Object.keys(byUser), loaded: true });
    },

    setBlock: async (userId, flags) => {
      const next = normalizeBlock(flags);
      if (isAnyBlock(next)) await usersApi.block(userId, next);
      else await usersApi.unblock(userId);
      apply(userId, next);
    },

    block: async (userId) => {
      await usersApi.block(userId, FULL_BLOCK);
      apply(userId, FULL_BLOCK);
    },

    unblock: async (userId) => {
      await usersApi.unblock(userId);
      apply(userId, NO_BLOCK);
    },

    report: async (userId, body) => {
      await usersApi.report(userId, body);
      if (body.block) apply(userId, FULL_BLOCK);
    },
  };
});

/** Части блокировки этого человека (ничего не заблокировано — всё false). */
export function blockOf(userId: string | null | undefined): BlockFlags {
  return (userId && useBlocksStore.getState().byUser[userId]) || NO_BLOCK;
}

/** Заблокирован ли он мной в этой части (без части — хоть в чём-то). */
export function isBlockedIn(userId: string | null | undefined, scope?: BlockScope): boolean {
  const flags = userId ? useBlocksStore.getState().byUser[userId] : undefined;
  return scope ? !!flags?.[scope] : isAnyBlock(flags);
}

/** Заблокирован ли этот человек мной: в этой части или, без части, хоть в чём-то. */
export function useIsBlocked(userId: string | null | undefined, scope?: BlockScope): boolean {
  return useBlocksStore((s) => {
    const flags = userId ? s.byUser[userId] : undefined;
    return scope ? !!flags?.[scope] : isAnyBlock(flags);
  });
}

export function useBlockOf(userId: string | null | undefined): BlockFlags {
  return useBlocksStore((s) => (userId && s.byUser[userId]) || NO_BLOCK);
}

import { create } from "zustand";
import { BackupError, readBackupFile } from "../crypto/backup";
import {
  type AccountProof,
  adoptBackupAsAccountKey,
  createAndUploadBackup,
  installAccountSeed,
  fetchKeyBackup,
  restoreFromBackup,
  rotateKeys,
  syncIdentityWithServer,
} from "../crypto/keys";
import { syncKeyArchive } from "../crypto/keyArchive";
import { logError } from "../utils/log";
import { reportDeviceKey, resetDeviceKeyReport } from "../crypto/deviceKeyReport";

/**
 * - ready: ключ устройства = ключ аккаунта, можно читать и отправлять.
 * - needs_restore: у аккаунта есть ключ с другого устройства — его нужно восстановить из копии.
 */
export type E2EStatus = "idle" | "checking" | "ready" | "needs_restore" | "error";

interface E2EState {
  userId: string | null;
  status: E2EStatus;
  hasLocalKey: boolean;
  hasServerBackup: boolean;
  accountPublicKey: string | null;
  localPublicKey: string | null;
  restorePromptOpen: boolean;
  busy: boolean;
  error: string | null;
  /** Растёт, когда на устройство пришли прежние ключи: историю пора расшифровать заново. */
  keyring: number;

  sync: (userId: string) => Promise<void>;
  restoreFromServer: (password: string) => Promise<void>;
  restoreFromFile: (file: File, password: string) => Promise<void>;
  createBackup: (password: string) => Promise<string>;
  /** Ключ переписки, полученный из ключа доступа. */
  unlockWithSeed: (seed: Uint8Array) => Promise<void>;
  rotate: (proof: AccountProof) => Promise<void>;
  adoptBackup: (blob: string, backupPassword: string, proof: AccountProof) => Promise<void>;
  setRestorePromptOpen: (open: boolean) => void;
  /** Прежние ключи: забрать с сервера и положить свои (force — по событию с другого устройства). */
  syncArchive: (force?: boolean) => Promise<void>;
  reset: () => void;
}

// Один раз на аккаунт и ключ за сеанс; дальше — по событию key_archive с другого устройства.
const archiveSynced = new Set<string>();

const initialState = {
  userId: null,
  status: "idle" as E2EStatus,
  hasLocalKey: false,
  hasServerBackup: false,
  accountPublicKey: null,
  localPublicKey: null,
  restorePromptOpen: false,
  busy: false,
  error: null,
  keyring: 0,
};

export const useE2EStore = create<E2EState>((set, get) => {
  function requireUserId(): string {
    const { userId } = get();
    if (!userId) throw new BackupError("Сначала войдите в аккаунт");
    return userId;
  }

  /** Выполняет действие с ключами; sync() на это время не вмешивается. */
  async function exclusive<T>(fn: (userId: string) => Promise<T>): Promise<T> {
    const userId = requireUserId();
    set({ busy: true });
    try {
      return await fn(userId);
    } finally {
      set({ busy: false });
      await get().sync(userId);
    }
  }

  return {
    ...initialState,

    sync: async (userId) => {
      if (get().busy) return;
      const prev = get();
      const settled = prev.status === "ready" || prev.status === "needs_restore";
      set({
        userId,
        // Повторная проверка не должна «мигать»: держим прежнее состояние до ответа.
        status: settled && prev.userId === userId ? prev.status : "checking",
        error: null,
      });
      try {
        const res = await syncIdentityWithServer(userId);
        if (get().userId !== userId) return;
        if (res.status === "ready") {
          set({
            status: "ready",
            hasLocalKey: true,
            hasServerBackup: res.hasServerBackup,
            accountPublicKey: res.publicKey,
            localPublicKey: res.publicKey,
            restorePromptOpen: false,
          });
          reportDeviceKey(userId, res.publicKey);
          void get().syncArchive();
        } else {
          set({
            status: "needs_restore",
            hasLocalKey: res.hasLocalKey,
            hasServerBackup: res.hasServerBackup,
            accountPublicKey: res.accountPublicKey,
            localPublicKey: res.localPublicKey,
            restorePromptOpen: prev.status !== "needs_restore" || prev.restorePromptOpen,
          });
          reportDeviceKey(userId, null);
        }
      } catch (err) {
        logError("e2e sync", err);
        set({ status: "error", error: "Не удалось проверить ключи шифрования" });
      }
    },

    restoreFromServer: (password) =>
      exclusive(async (userId) => {
        const blob = await fetchKeyBackup();
        if (!blob) throw new BackupError("На сервере нет резервной копии");
        await restoreFromBackup(userId, blob, password);
      }),

    restoreFromFile: (file, password) =>
      exclusive(async (userId) => {
        const blob = await readBackupFile(file);
        await restoreFromBackup(userId, blob, password);
      }),

    createBackup: (password) =>
      exclusive((userId) => createAndUploadBackup(userId, password)),

    unlockWithSeed: (seed) =>
      exclusive(async (userId) => {
        if (!(await installAccountSeed(userId, seed))) {
          throw new BackupError("Ключ переписки в этом ключе доступа устарел — откройте переписку другим способом");
        }
      }),

    rotate: (proof) =>
      exclusive(async (userId) => {
        await rotateKeys(userId, proof);
      }),

    adoptBackup: (blob, backupPassword, proof) =>
      exclusive(async (userId) => {
        await adoptBackupAsAccountKey(userId, blob, backupPassword, proof);
      }),

    setRestorePromptOpen: (open) => set({ restorePromptOpen: open }),

    syncArchive: async (force = false) => {
      const { userId, status, accountPublicKey } = get();
      if (!userId || status !== "ready" || !accountPublicKey) return;
      const key = `${userId}:${accountPublicKey}`;
      if (archiveSynced.has(key) && !force) return;
      archiveSynced.add(key);
      try {
        const added = await syncKeyArchive(userId);
        if (added && get().userId === userId) set((st) => ({ keyring: st.keyring + 1 }));
      } catch (err) {
        archiveSynced.delete(key);
        logError("key archive", err);
      }
    },

    reset: () => {
      resetDeviceKeyReport();
      set(initialState);
    },
  };
});

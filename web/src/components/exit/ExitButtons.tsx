import { useState } from "react";
import { createPortal } from "react-dom";
import { LogOut, TriangleAlert } from "lucide-react";
import { http } from "../../api/client";
import { wipeAfterEject } from "../../auth/eject";
import { useAuthStore } from "../../store/auth";
import { useE2EStore } from "../../store/e2e";
import Dialog from "../constellation/Dialog";
import { logError } from "../../utils/log";
import { useBackButton } from "../../platform/backButton";
import s from "./ExitButtons.module.css";

export type ExitKind = "logout" | "eject";

/** «Выйти» и аварийное «Катапультирование» внизу меню аватарки. Окна показывает ExitDialog. */
export default function ExitButtons({ onPick }: { onPick(kind: ExitKind): void }) {
  return (
    <div className={s.row}>
      <button type="button" className={s.logout} onClick={() => onPick("logout")}>
        <LogOut size={15} aria-hidden /> Выйти
      </button>
      <button type="button" className={s.eject} onClick={() => onPick("eject")}>
        <TriangleAlert size={15} aria-hidden /> Катапультирование
      </button>
    </div>
  );
}

/** Подтверждение: живёт вне меню, которое закрывается при выборе. */
export function ExitDialog({ kind, onClose }: { kind: ExitKind; onClose(): void }) {
  return createPortal(kind === "logout" ? <LogoutConfirm onClose={onClose} /> : <EjectConfirm onClose={onClose} />,
    document.body);
}

function LogoutConfirm({ onClose }: { onClose(): void }) {
  return (
    <Dialog title="Выйти" onClose={onClose} className={s.dialog}>
      <p className={s.question}>Вы действительно хотите выйти?</p>
      <div className={s.answers}>
        <button type="button" className={s.yes} onClick={() => useAuthStore.getState().logout("button")}>
          Да
        </button>
        <button type="button" className={s.no} onClick={onClose} autoFocus>
          Нет
        </button>
      </div>
    </Dialog>
  );
}

function EjectConfirm({ onClose }: { onClose(): void }) {
  const userId = useAuthStore((st) => st.user?.id ?? null);
  // Копии ключа на сервере нет — после стирания старую переписку не прочитать нигде.
  const noBackup = useE2EStore((st) => st.status === "ready" && !st.hasServerBackup);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useBackButton(() => { if (!busy) onClose(); });

  const eject = async () => {
    setBusy(true);
    setError(null);
    try {
      await http.post("/auth/eject");
    } catch (err) {
      logError("eject", err);
      setError("Не удалось связаться с сервером — ничего не изменилось. Попробуйте ещё раз.");
      setBusy(false);
      return;
    }
    const token = useAuthStore.getState().token;
    await wipeAfterEject(userId, () => {
      if (useAuthStore.getState().token === token) useAuthStore.getState().logout("ejected");
    });
  };

  return (
    <div className={s.ejectOverlay} onClick={busy ? undefined : onClose}>
      <div className={s.ejectDialog} role="alertdialog" aria-modal="true" aria-labelledby="eject-title"
        aria-describedby="eject-text" onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === "Escape" && !busy && onClose()}>
        <div className={s.stripes} aria-hidden />
        <div className={s.ejectBody}>
          <h3 id="eject-title" className={s.ejectTitle}>
            <TriangleAlert size={22} aria-hidden /> Катапультирование
          </h3>
          <p id="eject-text" className={s.question}>
            Вы действительно хотите выйти на всех устройствах и удалить ключи шифрования на них?
            Повторный вход будет возможен только через доверенный номер.
          </p>
          {noBackup && (
            <p className={s.warn}>
              Копии ключа на сервере нет: после удаления старую переписку будет не прочитать ни на одном
              устройстве.
            </p>
          )}
          {error && <p className={s.error} role="alert">{error}</p>}
          <div className={s.answers}>
            <button type="button" className={s.ejectYes} disabled={busy} onClick={() => void eject()}>
              {busy ? "Катапультируем…" : "Да"}
            </button>
            <button type="button" className={s.no} disabled={busy} onClick={onClose} autoFocus>
              Нет
            </button>
          </div>
        </div>
        <div className={s.stripes} aria-hidden />
      </div>
    </div>
  );
}

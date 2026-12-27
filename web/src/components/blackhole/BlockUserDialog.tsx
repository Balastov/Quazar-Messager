import { useState } from "react";
import { createPortal } from "react-dom";
import { adminApi, type AdminUser } from "../../api/admin";
import Dialog from "../constellation/Dialog";
import { apiError } from "../constellation/rules";
import s from "./BlackHole.module.css";

/** Блокировка на всём ресурсе. Своё окно, а не window.prompt: в приложении для компьютера (Electron) его нет. */
export default function BlockUserDialog({ user, onClose, onDone }: { user: AdminUser; onClose(): void; onDone(next: AdminUser): void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await adminApi.block(user.id, reason.trim()));
    } catch (err) {
      setError(apiError(err));
      setBusy(false);
    }
  };
  return createPortal(
    <Dialog title={`Заблокировать @${user.username}`} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} style={{ display: "grid", gap: 12 }}>
        <p className={s.hint}>Блокировка действует на всём ресурсе. Причину видят только владельцы ресурса.</p>
        <input
          className={s.input}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Причина (необязательно)"
          aria-label="Причина"
          maxLength={200}
          autoFocus
          disabled={busy}
        />
        {error && <div className={s.error}>{error}</div>}
        <div className={s.actions}>
          <button type="submit" className={`${s.btn} ${s.btnDanger}`} disabled={busy}>
            {busy ? "Блокируем…" : "Заблокировать"}
          </button>
          <button type="button" className={s.btn} onClick={onClose} disabled={busy}>
            Отмена
          </button>
        </div>
      </form>
    </Dialog>,
    document.body
  );
}

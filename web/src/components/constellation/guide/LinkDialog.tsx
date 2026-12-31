import { useState } from "react";
import { guideApi } from "../../../api/guide";
import type { StarDetail } from "../../../api/stars";
import { useGuideStore } from "../../../store/guide";
import Button from "../../ui/Button";
import Dialog from "../Dialog";
import VisitLink from "./VisitLink";
import { problem } from "./text";
import s from "../Constellation.module.css";

/** Ссылка для учеников: что по ней происходит и как её заменить. */
export default function LinkDialog({ detail, onClose }: { detail: StarDetail; onClose: () => void }) {
  const code = useGuideStore((st) => st.byStar[detail.id]?.code);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const replace = async () => {
    if (!window.confirm("Заменить ссылку? Старая перестанет открываться — новую придётся разослать всем. Знакомые устройства мы узнаем и по новой.")) return;
    setBusy(true);
    setError(null);
    try {
      useGuideStore.getState().apply(detail.id, await guideApi.replaceLink(detail.id));
    } catch (err) {
      setError(problem(err, "Не удалось заменить ссылку. Попробуйте ещё раз."));
    }
    setBusy(false);
  };
  return (
    <Dialog title="Ссылка для учеников" onClose={onClose}>
      {code && <VisitLink key={code} code={code} />}
      <p className={s.hint}>
        Она одна на всех и постоянная: её можно разослать или напечатать на визитке. В первый раз человек называет имя
        и ждёт в Очереди, а вы отмечаете, кто это. Дальше мы узнаём его устройство или аккаунт Quazar.
      </p>
      <p className={s.hint}>Сама ссылка ничего не открывает: чужой сможет только постучаться.</p>
      {error && <div className={s.error} role="alert">{error}</div>}
      <div className={s.dialogActions}>
        <Button look="quiet" disabled={busy || !code} onClick={() => void replace()}>Заменить ссылку</Button>
        <Button onClick={onClose}>Готово</Button>
      </div>
    </Dialog>
  );
}

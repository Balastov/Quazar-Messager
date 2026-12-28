import { useState, type ReactNode } from "react";
import { Ban } from "lucide-react";
import Mark from "./Mark";
import { useIsBlocked, type BlockScope } from "../../store/blocks";
import s from "./Constellation.module.css";

interface Props {
  senderId: string | null | undefined;
  /** Лента Спутника — satellites, чат Планеты/Комнаты — rooms. */
  scope: BlockScope;
  children: ReactNode;
}

/** Сообщение того, кого я заблокировал здесь, свёрнуто: открыть можно по нажатию. */
export default function BlockedGate({ senderId, scope, children }: Props) {
  const blocked = useIsBlocked(senderId, scope);
  const [shown, setShown] = useState(false);
  if (!blocked || shown) return <>{children}</>;
  return (
    <div className={s.blockedMessage}>
      <Mark icon={Ban} /> Сообщение заблокированного пользователя
      <button type="button" onClick={() => setShown(true)}>
        Показать
      </button>
    </div>
  );
}

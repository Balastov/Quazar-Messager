import { useState } from "react";
import { Lock } from "lucide-react";
import Mark from "./Mark";
import type { StarDetail, StarMessage } from "../../api/stars";
import MeetingRecapDialog from "./MeetingRecapDialog";
import r from "./RecordingCard.module.css";

/** Кнопка под опубликованными итогами встречи. У закрытой встречи в тексте только «Итоги закрытой встречи» —
 *  сами итоги открываются здесь, сервер покажет их только участникам. */
export default function RecapMessage({ message, detail }: { message: StarMessage; detail: StarDetail }) {
  const [open, setOpen] = useState(false);
  const recap = message.recap;
  if (!recap || detail.kind !== "work" || detail.my_role === "visitor") return null;
  return <>
    <div className={r.actions}>
      <button type="button" className={r.secondary} onClick={() => setOpen(true)}>
        {recap.hidden ? <><Mark icon={Lock} /> Открыть итоги</> : "Открыть итоги"}
      </button>
    </div>
    {recap.hidden && <div className={r.hint}>Итоги закрытой встречи видят только её участники.</div>}
    {open && <MeetingRecapDialog detail={detail} recapId={recap.id} roomId={recap.room_id ?? undefined}
      onClose={() => setOpen(false)} />}
  </>;
}

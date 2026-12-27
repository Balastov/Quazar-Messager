import { useLayoutEffect, useRef, useState } from "react";
import type { StarDetail } from "../../api/stars";
import { CONTENT_MIN, MEMBERS_COLLAPSED, MEMBERS_DEFAULT, MEMBERS_MAX, MEMBERS_MIN, useLayoutStore } from "../../store/layout";
import PaneResizer from "../layout/PaneResizer";
import MembersPanel from "./MembersPanel";
import s from "./Constellation.module.css";

interface Props {
  detail: StarDetail;
  onClose: () => void;
  /** Поверх Планеты/Комнаты; иначе — колонкой рядом с содержимым. */
  overlay?: boolean;
}

/** «Участники» на компьютере: ширину тянут за левый край вплоть до колонки аватаров. */
export default function MembersDock({ detail, onClose, overlay = false }: Props) {
  const saved = useLayoutStore((st) => st.membersWidth);
  const [drag, setDrag] = useState<number | null>(null);
  const width = drag ?? saved ?? MEMBERS_DEFAULT;
  const ref = useRef<HTMLDivElement>(null);

  // Шапка Комнаты оставляет панели место (Work.module.css), не перерисовываясь на каждый сдвиг мыши.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--members-width", `${width}px`);
  }, [width]);

  const max = () => {
    const place = ref.current?.parentElement;
    const room = overlay
      ? place?.parentElement?.clientWidth
      : place && place.clientWidth + (place.previousElementSibling?.clientWidth ?? 0) - CONTENT_MIN;
    return Math.min(MEMBERS_MAX, room ?? MEMBERS_MAX);
  };
  const commit = (value: number | null) => {
    setDrag(null);
    useLayoutStore.getState().setMembersWidth(value);
  };

  return (
    <div ref={ref} className={s.membersDock} style={{ width }}>
      <PaneResizer label="Ширина участников" side="left" width={width} min={MEMBERS_COLLAPSED} gap={MEMBERS_MIN} max={max}
        onChange={setDrag} onCommit={commit} onReset={() => commit(null)} />
      <MembersPanel detail={detail} onClose={onClose} compact={width === MEMBERS_COLLAPSED} />
    </div>
  );
}

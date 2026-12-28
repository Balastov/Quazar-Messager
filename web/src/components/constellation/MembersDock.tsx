import { useLayoutEffect, useRef, useState } from "react";
import type { StarDetail } from "../../api/stars";
import { CONTENT_MIN, MEMBERS_COLLAPSED, MEMBERS_DEFAULT, MEMBERS_MAX, MEMBERS_MIN, fitMembers, useLayoutStore } from "../../store/layout";
import PaneResizer from "../layout/PaneResizer";
import MembersPanel from "./MembersPanel";
import { CHAT_MIN } from "./roomChatWidth";
import s from "./Constellation.module.css";

interface Props {
  detail: StarDetail;
  onClose: () => void;
  /** Поверх Планеты/Комнаты; иначе — колонкой рядом с содержимым. */
  overlay?: boolean;
  /** В Комнате открыт чат: панель стоит рядом с ним и оставляет ему место. */
  besideChat?: boolean;
}

/** «Участники» на компьютере: ширину тянут за левый край вплоть до колонки аватаров. */
export default function MembersDock({ detail, onClose, overlay = false, besideChat = false }: Props) {
  const saved = useLayoutStore((st) => st.membersWidth);
  const [drag, setDrag] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // Ширина всей Комнаты вместе с чатом: в узком окне панель уступает чату, запомненная ширина не меняется.
  const [place, setPlace] = useState(Number.POSITIVE_INFINITY);
  const width = fitMembers(drag ?? saved ?? MEMBERS_DEFAULT, besideChat ? place - CHAT_MIN : Number.POSITIVE_INFINITY);

  useLayoutEffect(() => {
    const layout = ref.current?.parentElement?.parentElement;
    if (!besideChat || !layout) return;
    const measure = () => setPlace(layout.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout, { box: "border-box" });
    return () => observer.disconnect();
  }, [besideChat]);

  // Шапка и чат Комнаты оставляют панели место (Work.module.css), не перерисовываясь на каждый сдвиг мыши.
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--members-width", `${width}px`);
  }, [width]);

  const max = () => {
    const column = ref.current?.parentElement;
    const layout = column?.parentElement?.clientWidth;
    if (besideChat && layout) return fitMembers(MEMBERS_MAX, layout - CHAT_MIN);
    const room = overlay
      ? layout
      : column && column.clientWidth + (column.previousElementSibling?.clientWidth ?? 0) - CONTENT_MIN;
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

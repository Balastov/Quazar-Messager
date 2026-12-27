import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLayoutStore } from "../../store/layout";
import { IconStarHeadphonesOff, IconStarMicOff } from "../icons";
import Dialog from "./Dialog";
import HandMark from "./HandMark";
import { orbitLayout, planetColor, type OrbitLayout } from "./orbitLayout";
import s from "./RoomOrbit.module.css";

export interface OrbitPerson {
  id: string;
  name: string;
  /** Аватарка: занимает весь отведённый круг. */
  face: ReactNode;
  status: string;
  speaking: boolean;
  muted: boolean;
  deaf: boolean;
  hand: boolean;
  me: boolean;
}

/** Люди на орбите вокруг Комнаты, вы — внизу. Нажатие на человека — громкость и действия. */
export default function RoomOrbit({ roomId, people, layout, onPick }: {
  roomId: string; people: OrbitPerson[]; layout: OrbitLayout; onPick: (id: string) => void;
}) {
  const { height, face, cell, planet, a, b, middle, seats } = layout;
  const ring = (dx: number, dy: number): CSSProperties => ({ width: (a + dx) * 2, height: (b + dy) * 2, top: middle - b - dy });
  return (
    <div className={s.orbit} style={{ height, "--face": `${face}px` } as CSSProperties} role="group" aria-label="Участники">
      <span className={s.ring} style={ring(0, 0)} aria-hidden />
      <span className={`${s.ring} ${s.outer}`} style={ring(44, 34)} aria-hidden />
      <span className={s.planet} style={{ width: planet, height: planet * 0.72, top: middle - planet * 0.36 }} aria-hidden>
        <RingedPlanet color={planetColor(roomId)} />
      </span>
      {people.map((person, i) => {
        const inner = (
          <>
            <span className={`${s.face} ${person.speaking ? s.speaking : ""}`}>
              {person.face}
              {person.hand && <HandMark size={30} corner />}
              {person.muted && <span className={`${s.badge} ${s.mic}`} title="Микрофон выключен"><IconStarMicOff size={15} /></span>}
              {person.deaf && <span className={`${s.badge} ${s.sound}`} title="Динамики выключены"><IconStarHeadphonesOff size={15} /></span>}
            </span>
            <span className={s.name}>{person.name}{person.me ? " (вы)" : ""}</span>
            <span className={`${s.status} ${person.speaking ? s.loud : ""}`}>
              {person.status}{person.deaf ? <span className={s.srOnly}>, динамики выключены</span> : null}
            </span>
          </>
        );
        const style = { left: seats[i].x - cell / 2, top: seats[i].y - face / 2, width: cell };
        return person.me
          ? <div key={person.id} className={s.person} style={style}>{inner}</div>
          : <button key={person.id} type="button" className={s.person} style={style} title="Громкость и действия"
              onClick={() => onPick(person.id)}>{inner}</button>;
      })}
    </div>
  );
}

function RingedPlanet({ color }: { color: string }) {
  const id = useId();
  const light = `color-mix(in srgb, ${color}, #fff 55%)`;
  return (
    <svg viewBox="0 0 100 72" width="100%" height="100%">
      <defs>
        <radialGradient id={id} cx="0.3" cy="0.3" r="0.85">
          <stop offset="0" style={{ stopColor: light }} />
          <stop offset="0.5" style={{ stopColor: color }} />
          <stop offset="1" style={{ stopColor: `color-mix(in srgb, ${color}, #000 55%)` }} />
        </radialGradient>
      </defs>
      <g transform="rotate(-16 50 36)" fill="none" strokeWidth="3.4" style={{ stroke: light }}>
        <path d="M2 36A48 12 0 0 1 98 36" opacity="0.55" />
        <circle cx="50" cy="36" r="33" fill={`url(#${id})`} stroke="none" />
        <path d="M2 36A48 12 0 0 0 98 36" />
      </g>
    </svg>
  );
}

/**
 * Кто в Комнате: орбита, пока все помещаются, иначе карточки. people = null — орбита сейчас ни к чему
 * (камеры, показ экрана). Карточки можно выбрать и насовсем — запоминается на устройстве.
 */
export function RoomPeople({ roomId, people, card, cards }: {
  roomId: string; people: OrbitPerson[] | null; card: (id: string) => ReactNode; cards: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const asCards = useLayoutStore((st) => st.roomCards);
  const setAsCards = useLayoutStore((st) => st.setRoomCards);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const layout = people && orbitLayout(width, people.length);
  const person = layout && !asCards ? people.find((p) => p.id === picked && !p.me) : undefined;
  return (
    <div ref={box} className={s.people}>
      {layout && (
        <button type="button" className={s.view} onClick={() => setAsCards(!asCards)}>
          {asCards ? "Показать орбиту" : "Показать карточки"}
        </button>
      )}
      {layout && !asCards ? <RoomOrbit roomId={roomId} people={people} layout={layout} onPick={setPicked} /> : cards}
      {person && <Dialog title="Громкость и действия" className={s.about} onClose={() => setPicked(null)}>{card(person.id)}</Dialog>}
    </div>
  );
}

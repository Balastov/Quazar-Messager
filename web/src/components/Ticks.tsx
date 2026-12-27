/** Галочка как замкнутая фигура: её можно и залить, и обвести по контуру. */
const TICK = "M3.49 5.65L5.73 7.75L10.84 2.13L12.76 3.87L5.87 11.45L1.71 7.55Z";
const STEP = 12;

/** Одна — отправлено, две — доставлено (по контуру), две залитые — прочитано. Цвет берётся у родителя. */
export default function Ticks({ status }: { status: string }) {
  const read = status === "read";
  const double = read || status === "delivered";
  const width = double ? 14.5 + STEP : 14.5;
  return (
    <svg viewBox={`0 0 ${width} 13.8`} style={{ height: "1em", width: `${width / 13.8}em`, display: "block" }}
      fill={read ? "currentColor" : "none"} stroke="currentColor" strokeWidth={read ? 0.4 : 1} strokeLinejoin="round" aria-hidden="true">
      <path d={TICK} />
      {double && <path d={TICK} transform={`translate(${STEP} 0)`} />}
    </svg>
  );
}

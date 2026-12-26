/** Сколько людей, самое большее, сажаем на орбиту: дальше удобнее карточки. */
export const ORBIT_MAX = 8;

/** Имя и состояние под аватаркой. */
const LABEL = 52;
const GAP = 8;
/** Место вокруг орбиты: рамке говорящего и поднятой руке. */
const EDGE = 12;
const TALLEST = 680;

export interface OrbitLayout {
  height: number;
  /** Аватарка и ширина подписи. */
  face: number;
  cell: number;
  planet: number;
  /** Полуоси орбиты и её центр по высоте (по горизонтали центр — середина). */
  a: number;
  b: number;
  middle: number;
  /** Центры аватарок: первый — внизу, дальше по часовой стрелке. */
  seats: { x: number; y: number }[];
}

/** Люди по кругу вокруг планеты. null — без наложений не помещаются. */
export function orbitLayout(width: number, count: number): OrbitLayout | null {
  if (width < 300 || count < 1 || count > ORBIT_MAX) return null;
  const used = Math.min(width, 860);
  const face = Math.round(Math.min(92, Math.max(60, used * 0.19)));
  const cell = Math.floor(Math.min(156, used / 3.1));
  const largest = Math.min(200, used * 0.33);
  const a = (used - cell) / 2;
  const tall = face + LABEL + GAP;
  for (let b = Math.max(130, Math.round(face * 1.6)); ; b += 10) {
    const height = b * 2 + face + LABEL + EDGE * 2;
    if (height > TALLEST) return null;
    const middle = EDGE + face / 2 + b;
    const seats = Array.from({ length: count }, (_, i) => {
      const angle = Math.PI / 2 + (2 * Math.PI * i) / count;
      return { x: width / 2 + a * Math.cos(angle), y: middle + b * Math.sin(angle) };
    });
    const apart = seats.every((p, i) => seats.slice(i + 1).every((q) => Math.abs(p.x - q.x) >= cell || Math.abs(p.y - q.y) >= tall));
    if (!apart) continue;
    // Тесно — планета меньше. Аватарка с подписью занимает от y − face/2 до y + face/2 + LABEL, планета — ±0,36 своей ширины.
    const planet = [1, 0.85, 0.7, 0.55].map((part) => Math.round(largest * part)).find((size) => seats.every((p) =>
      Math.abs(p.x - width / 2) >= (cell + size) / 2 - 4
      || p.y + face / 2 + LABEL <= middle - size * 0.36 || p.y - face / 2 >= middle + size * 0.36));
    if (planet) return { height, face, cell, planet, a, b, middle, seats };
  }
}

const PLANETS = ["#8b4dff", "#1f9e86", "#d63b80", "#2f7bff", "#d9772b"];

/** Цвет планеты — по номеру комнаты, тот же, что в Quazar Next (String.hashCode). */
export function planetColor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
  return PLANETS[(hash & 0x7fffffff) % PLANETS.length];
}

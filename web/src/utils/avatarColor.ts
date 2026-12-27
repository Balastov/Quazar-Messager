/** Пары цветов аватаров без фото: белые буквы читаются на каждом. */
const COLORS = [
  ["#9a48e6", "#6d28d9"],
  ["#17806a", "#0f5f55"],
  ["#d42e7c", "#a31c5e"],
  ["#2f74e0", "#1e55b5"],
  ["#c2571a", "#93380f"],
  ["#1583a0", "#0d5c74"],
];

/** Фон аватара без фото. Цвет считается по имени: у одного человека он одинаков на всех экранах. */
export function avatarColors(name: string): string {
  let hash = 0;
  for (const char of name.trim().toLowerCase()) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) | 0;
  // Перемешиваем биты: без этого остаток от деления зависит почти только от суммы букв.
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash ^= hash >>> 16;
  const [from, to] = COLORS[(hash & 0x7fffffff) % COLORS.length];
  return `linear-gradient(145deg, ${from}, ${to})`;
}

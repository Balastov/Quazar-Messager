/** Фразы ожидания ответа AI сменяются каждые 10 секунд. */
export const WAIT_PHRASE_INTERVAL_MS = 10_000;

/**
 * Случайный порядок без повторов: фраза вернётся только после того, как прозвучат все остальные,
 * и на стыке двух кругов одна и та же фраза не встанет подряд.
 */
export function phraseDeck(phrases: readonly string[], random: () => number = Math.random) {
  const unique = [...new Set(phrases.map((phrase) => phrase.trim()).filter(Boolean))];
  let deck: string[] = [];
  let last: string | undefined;
  return (): string | undefined => {
    if (!unique.length) return undefined;
    if (!deck.length) {
      deck = [...unique];
      for (let i = deck.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      // Берём с конца: если там прошлая фраза — меняем её местами с первой.
      if (deck.length > 1 && deck[deck.length - 1] === last) [deck[0], deck[deck.length - 1]] = [deck[deck.length - 1], deck[0]];
    }
    last = deck.pop();
    return last;
  };
}

import { useEffect, useMemo, useState } from "react";
import { WAIT_PHRASE_INTERVAL_MS, phraseDeck } from "./telescopeWaitPhrases";
import t from "./TelescopeView.module.css";

/** Пока ИИ готовит ответ: фразы из справочника «Чёрной дыры» в случайном порядке, фирменным зелёным. */
export default function TelescopeWaitPhrase({ phrases }: { phrases: readonly string[] }) {
  const next = useMemo(() => phraseDeck(phrases), [phrases]);
  const [shown, setShown] = useState(() => ({ next, phrase: next() }));
  // Справочник обновился — сразу начинаем новую колоду.
  if (shown.next !== next) setShown({ next, phrase: next() });
  useEffect(() => {
    const timer = setInterval(() => setShown({ next, phrase: next() }), WAIT_PHRASE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [next]);
  const { phrase } = shown;
  if (!phrase) return null;
  // aria-hidden: смену фраз раз в 10 секунд не зачитываем — о том, что идёт ответ, говорит «отвечает».
  return <p key={phrase} className={t.waitPhrase} aria-hidden>{phrase}</p>;
}

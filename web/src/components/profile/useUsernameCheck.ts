import { useEffect, useState } from "react";
import { authApi } from "../../api/auth";
import { usernameProblem } from "../../utils/profile";

export type UsernameCheck =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok" }
  | { state: "unavailable"; retry: () => void }
  | { state: "bad"; message: string };

/** Никнейм при вводе: сначала правила локально, потом занятость на сервере (с задержкой).
 *  current — свой нынешний ник: он «свободен» в любом регистре. */
export function useUsernameCheck(value: string, current?: string): UsernameCheck {
  const [result, setResult] = useState<{ name: string; round: number; check: UsernameCheck }>();
  const [round, setRound] = useState(0);
  const name = value.trim().replace(/^@/, "");
  const problem = name && name !== current ? usernameProblem(name) : null;

  useEffect(() => {
    setResult(undefined);
    if (!name || problem || name.toLowerCase() === current?.toLowerCase()) return;
    let cancelled = false;
    const finish = (check: UsernameCheck) => {
      if (!cancelled) setResult({ name, round, check });
    };
    const timer = window.setTimeout(() => {
      authApi
        .checkUsername(name)
        .then(r => finish(r.available ? { state: "ok" } : { state: "bad", message: r.reason ?? "Никнейм недоступен" }))
        .catch(() => finish({ state: "unavailable", retry: () => setRound(value => value + 1) }));
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [name, current, problem, round]);

  if (!name || name === current) return { state: "idle" };
  if (problem) return { state: "bad", message: problem };
  if (name.toLowerCase() === current?.toLowerCase()) return { state: "ok" };
  return result?.name === name && result.round === round ? result.check : { state: "checking" };
}

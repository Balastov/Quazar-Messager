import { useState } from "react";
import { Briefcase, Gamepad2, Sparkles, type LucideIcon } from "lucide-react";
import Mark from "./Mark";
import type { StarKind, StarLimits } from "../../api/stars";
import { useStarsStore } from "../../store/stars";
import Dialog from "./Dialog";
import BusinessCard from "../premium/BusinessCard";
import PremiumUpsell from "../premium/PremiumUpsell";
import { ownStars } from "../premium/premiumText";
import { apiError } from "./rules";
import s from "./Constellation.module.css";

interface Props {
  onClose: () => void;
}

/** Чем типы отличаются. Пределы игровой Звезды зависят от Premium; 0 — без ограничений, как и в рабочей. */
function kinds(limits: StarLimits | null): { kind: StarKind; Icon: LucideIcon; title: string; points: string[] }[] {
  const { gaming_max_satellites: satellites = 3, gaming_max_planets: planets = 5 } = limits ?? {};
  return [
    {
      kind: "gaming",
      Icon: Gamepad2,
      title: "Игры",
      points: [
        "Для друзей и сообществ",
        "Голосовые Планеты простым списком",
        "Временные Планеты на один вечер",
        satellites && planets ? `До ${satellites} Спутников и ${planets} Планет` : "Спутников и Планет без ограничений",
      ],
    },
    {
      kind: "work",
      Icon: Briefcase,
      title: "Работа",
      points: [
        "Для команды и компании",
        "Карта офиса: этажи и Комнаты",
        "Брони, запись встреч, задачи",
        "Спутников и Комнат без ограничений",
      ],
    },
    // Старый сервер о «Путеводной» не знает.
    ...(limits?.can_create_guide !== undefined ? [{
      kind: "guide" as const,
      Icon: Sparkles,
      title: "Путеводная",
      points: [
        "Для репетитора или врача",
        "У каждого ученика своя Комната, а ссылка одна на всех",
        "Следующий не видит предыдущего",
        "Очередь, расписание, «Следующий»",
      ],
    }] : []),
  ];
}

export default function CreateStarDialog({ onClose }: Props) {
  const limits = useStarsStore((st) => st.limits);
  const createStar = useStarsStore((st) => st.createStar);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<StarKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshLimits = useStarsStore((st) => st.refreshLimits);
  const limitReached = !!limits && limits.max_owned_stars !== null && limits.owned_stars >= limits.max_owned_stars;
  // Звёзды «Работа» — с Quazar Premium (и в пробном месяце).
  const workLocked = limits?.can_create_work === false;
  const needsPremium = kind === "work" && workLocked;
  // «Путеводная» — с подпиской «Бизнес».
  const guideLocked = limits?.can_create_guide === false;
  const needsBusiness = kind === "guide" && guideLocked;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kind || !name.trim() || needsPremium || needsBusiness) return;
    setBusy(true);
    setError(null);
    try {
      await createStar(name.trim(), kind);
      onClose();
    } catch (err) {
      setError(apiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="Новая Звезда" onClose={onClose}>
      {limitReached ? (
        <>
          <p className={s.hint}>
            У вас уже {ownStars(limits.owned_stars)} из {limits.max_owned_stars} возможных. Чтобы
            создать новую, подключите Quazar Premium — или удалите одну из своих Звёзд либо
            передайте её другому участнику (Настройки Звезды → «Звезда»).
          </p>
          <PremiumUpsell onUpgraded={() => void refreshLimits()} onOpenSettings={onClose} />
          <button type="button" className={s.secondary} onClick={onClose}>
            Понятно
          </button>
        </>
      ) : (
        <form className={s.list} onSubmit={(e) => void submit(e)}>
          <label className={s.label}>
            Название
            <input
              className={s.input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={64}
              placeholder="Например, «Отдел продаж» или «Вечерний рейд»"
              autoFocus
              disabled={busy}
            />
          </label>

          <div className={s.kindsIntro}>
            <h3 id="star-kind-title">Для чего вам Звезда?</h3>
            <p className={s.hint}>
              Переписка, голос, камера, показ экрана и файлы есть в любой. Разница в том, как всё устроено:
            </p>
          </div>
          <div className={s.kinds} role="group" aria-labelledby="star-kind-title">
            {kinds(limits).map((k) => (
              <button
                key={k.kind}
                type="button"
                className={kind === k.kind ? s.kindActive : s.kind}
                onClick={() => setKind(k.kind)}
                aria-pressed={kind === k.kind}
                disabled={busy}
              >
                <span className={s.kindTitle}>
                  <Mark icon={k.Icon} size={16} /> {k.title}
                  {k.kind === "work" && workLocked && <span className={s.kindPremium}> · с Premium</span>}
                  {k.kind === "guide" && guideLocked && <span className={s.kindPremium}> · с «Бизнесом»</span>}
                </span>
                <span className={s.kindPoints}>
                  {k.points.map((point) => (
                    <span key={point}>{point}</span>
                  ))}
                </span>
              </button>
            ))}
          </div>

          {needsPremium ? (
            <>
              <p className={s.hint}>
                Звёзды «Работа» создаются с Quazar Premium — в пробном месяце тоже. Игровую Звезду можно
                создать и без него.
              </p>
              <PremiumUpsell onUpgraded={() => void refreshLimits()} onOpenSettings={onClose} />
            </>
          ) : needsBusiness ? (
            <>
              <p className={s.hint}>«Путеводную» можно создать только с подпиской «Бизнес».</p>
              <BusinessCard />
            </>
          ) : (
            <p className={`${s.hint} ${s.warn}`}>Выбирайте сразу: сменить тип потом нельзя.</p>
          )}
          {limits && (
            <p className={s.hint}>
              {limits.max_owned_stars === null
                ? `Своих Звёзд: ${limits.owned_stars}, без ограничения.`
                : `Создано ${limits.owned_stars} из ${limits.max_owned_stars}.`}{" "}
              В одной Звезде — до{" "}
              {limits.max_star_members} участников.
            </p>
          )}
          {error && <div className={s.error}>{error}</div>}

          <button
            type="submit"
            className={s.primary}
            disabled={busy || !kind || !name.trim() || needsPremium || needsBusiness}
          >
            {busy ? "Создаём…" : "Создать Звезду"}
          </button>
        </form>
      )}
    </Dialog>
  );
}

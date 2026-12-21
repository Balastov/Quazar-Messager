import ExitButtons, { ExitDialog, type ExitKind } from "./exit/ExitButtons";
import { useEffect, useRef, useState, type ComponentType } from "react";
import InboxBell from "./InboxBell";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useAuthStore } from "../store/auth";
import { useE2EStore } from "../store/e2e";
import { useUiStore, type SettingsSection } from "../store/ui";
import SwipeBack from "../navigation/SwipeBack";
import { SETTINGS_GROUPS, sectionInfo } from "./settings/sections";
import { useTourStore } from "../tour/store";
import { TOURS, tourAvailable } from "../tour/tours";
import { useStarsStore } from "../store/stars";
import KeyWarning from "./settings/KeyWarning";
import ProfileSection from "./settings/ProfileSection";
import StatusSection from "./settings/StatusSection";
import ChatsSection from "./settings/ChatsSection";
import DevicesSection from "./settings/DevicesSection";
import PremiumSection from "./settings/PremiumSection";
import AccountSection from "./settings/AccountSection";
import AppearanceSection from "./settings/AppearanceSection";
import NotificationsSection from "./settings/NotificationsSection";
import CallsSection from "./settings/CallsSection";
import PrivacySection from "./settings/PrivacySection";
import SecuritySection from "./settings/SecuritySection";
import AboutSection from "./settings/AboutSection";
import LearningSection from "./settings/LearningSection";
import AgentsSection from "./settings/AgentsSection";
import base from "./SettingsView.module.css";
import s from "./settings/Settings.module.css";
import { usePhoneLayout } from "../navigation/usePhoneLayout";

const CONTENT: Record<SettingsSection, ComponentType> = {
  profile: ProfileSection,
  status: StatusSection,
  notifications: NotificationsSection,
  calls: CallsSection,
  chats: ChatsSection,
  appearance: AppearanceSection,
  account: AccountSection,
  devices: DevicesSection,
  privacy: PrivacySection,
  premium: PremiumSection,
  security: SecuritySection,
  agents: AgentsSection,
  learning: LearningSection,
  about: AboutSection,
};


/** Красная точка у раздела «Шифрование» — переписка на этом устройстве не читается. Пароль для восстановления необязателен — о нём не напоминаем. */
function useSecurityMark(): "alert" | null {
  const status = useE2EStore((st) => st.status);
  return status === "needs_restore" ? "alert" : null;
}

/**
 * Настройки по разделам. На компьютере — список разделов слева и открытый раздел справа,
 * на телефоне — список, раздел открывается отдельным экраном (назад — кнопкой или свайпом).
 */
export default function SettingsView() {
  const user = useAuthStore((st) => st.user);
  const stored = useUiStore((st) => st.settingsSection);
  const setSection = useUiStore((st) => st.setSettingsSection);
  const phone = usePhoneLayout();
  const [exiting, setExiting] = useState<ExitKind | null>(null);
  const mark = useSecurityMark();
  const rootRef = useRef<HTMLDivElement>(null);
  const progress = useTourStore((st) => st.progress);
  // Не всё пройдено — «Обучение» в зелёной рамке на своём месте (не прыгает по списку).
  // Обучения по Звёздам считаем, только если такая Звезда есть (без неё их не пройти).
  useStarsStore((st) => st.stars);
  const learningPending = !!progress && TOURS.some((tour) => tourAvailable(tour) && progress[tour.id]?.state !== "done");
  useEffect(() => {
    if (!useTourStore.getState().progress) void useTourStore.getState().load();
  }, []);
  // Сохранённый раздел мог исчезнуть в новой версии.
  const known = sectionInfo(stored) ? stored : null;
  const section: SettingsSection | null = known ?? (phone ? null : "profile");

  useEffect(() => {
    rootRef.current?.scrollTo?.({ top: 0 });
  }, [section]);

  if (!user) return null;

  // Телефон: те же «Выйти» и «Катапультирование», что в меню аватарки, — аватарки на телефоне нет.
  const exitRow = (
    <div className={s.exitRow}>
      <ExitButtons onPick={setExiting} />
      {exiting && <ExitDialog kind={exiting} onClose={() => setExiting(null)} />}
    </div>
  );

  const nav = (
    <nav className={s.nav} aria-label="Разделы настроек">
      {SETTINGS_GROUPS.map((group) => (
        <div key={group.title} className={s.navGroup} role="group" aria-label={group.title}>
          <div className={s.navGroupTitle} aria-hidden>{group.title}</div>
          <div className={s.navGroupItems}>
          {group.sections.map(({ id, title, subtitle, Icon }) => (
            <button
              key={id}
              type="button"
              className={`${s.navItem} ${id === "learning" && learningPending ? s.navItemLearn : ""}`}
              data-settings-section={id}
              data-tour={`settings-${id}`}
              aria-current={!phone && section === id ? "page" : undefined}
              onClick={() => setSection(id)}
            >
              <span className={`${s.navIcon} ${id === "premium" ? s.navIconPremium : ""}`}>
                <Icon size={18} aria-hidden />
              </span>
              <span className={s.navText}>
                <span className={s.navTitle}>{title}</span>
                {phone && <span className={s.navSubtitle}>{subtitle}</span>}
              </span>
              {id === "security" && mark && (
                <span
                  className={`${s.mark} ${s.markAlert}`}
                  aria-label="Переписка не читается"
                />
              )}
              {phone && <ChevronRight size={18} className={s.chevron} aria-hidden />}
            </button>
          ))}
          </div>
        </div>
      ))}
    </nav>
  );

  if (phone && !section) {
    return (
      <div className={base.root} ref={rootRef}>
        <div className={s.phoneList}>
          <div className={s.phoneTitleRow}>
            <h2 className={base.title}>Настройки</h2>
            <InboxBell variant="floating" />
          </div>
          {exitRow}
          <KeyWarning />
          {nav}
        </div>
      </div>
    );
  }

  const info = sectionInfo(section)!;
  const Content = CONTENT[info.id];
  const content = (
    <div className={s.content}>
      {phone ? (
        <div className={s.phoneHeader}>
          <button
            type="button"
            className={s.back}
            aria-label="Назад к разделам настроек"
            onClick={() => setSection(null)}
          >
            <ChevronLeft size={20} aria-hidden /> Назад
          </button>
          <h2 className={base.title}>{info.title}</h2>
        </div>
      ) : (
        <h2 className={base.title}>{info.title}</h2>
      )}
      {/* В «Шифровании» о ключе говорит своя карточка. */}
      {info.id !== "security" && <KeyWarning />}
      <Content key={info.id} />
    </div>
  );

  if (phone) {
    return (
      <SwipeBack className={s.swipe} screenId={info.id} onBack={() => setSection(null)}>
        <div className={base.root} ref={rootRef}>
          {content}
        </div>
      </SwipeBack>
    );
  }

  return (
    <div className={base.root} ref={rootRef}>
      <div className={s.layout}>
        <aside className={s.side}>
          <h2 className={base.title}>Настройки</h2>
          {nav}
        </aside>
        {content}
      </div>
    </div>
  );
}

import { useRef } from "react";
import { usersApi } from "../../api/users";
import { useAuthStore } from "../../store/auth";
import { useUiStore } from "../../store/ui";
import { displayName } from "../../utils/profile";
import { formatPhoneDisplay } from "../../utils/phone";
import UserAvatar from "../UserAvatar";
import PremiumBadge from "../premium/PremiumBadge";
import PremiumStatus from "../premium/PremiumStatus";
import ProfileEditor from "../profile/ProfileEditor";
import { useSettingsRun } from "./useSettingsRun";
import s from "../SettingsView.module.css";

const MAX_AVATAR_BYTES = 3 * 1024 * 1024;

/** Профиль: фото, имя, никнейм и почта. Статус и рабочее время — в «Статус и присутствие». */
export default function ProfileSection() {
  const user = useAuthStore((st) => st.user);
  const setUser = useAuthStore((st) => st.setUser);
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, run, setStatus, feedback } = useSettingsRun();
  if (!user) return null;

  return (
    <>
      <section className={s.card}>
        <div className={s.profileRow}>
          <UserAvatar username={displayName(user)} avatarUrl={user.avatar_url} size="lg" />
          <div className={s.meta}>
            <div className={s.name}>
              {displayName(user)}
              {user.is_premium && <PremiumBadge size={16} />}
            </div>
            <div className={s.phone}>
              @{user.username} · {formatPhoneDisplay(user.phone)}
              {user.phone_discoverable === false && " · скрыт"}
            </div>
            {user.premium?.active && (
              <button type="button" className={s.premiumLine} onClick={() => useUiStore.getState().setSettingsSection("premium")}>
                <PremiumStatus state={user.premium} />
              </button>
            )}
          </div>
        </div>
        <p className={s.hint}>Фото: JPEG, PNG, WebP или GIF, не больше 3 МБ.</p>
        <div className={s.rowBtns}>
          <button type="button" className={s.secondary} disabled={busy} onClick={() => fileRef.current?.click()}>
            Загрузить фото
          </button>
          {user.avatar_url && (
            <button
              type="button"
              className={s.secondary}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setUser(await usersApi.removeAvatar());
                  setStatus("Аватар удалён");
                })
              }
            >
              Удалить фото
            </button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          className={s.hidden}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void run(async () => {
              if (file.size > MAX_AVATAR_BYTES) throw new Error("Файл больше 3 МБ");
              if (!file.type.startsWith("image/")) throw new Error("Нужен файл изображения");
              setUser(await usersApi.uploadAvatar(file));
              setStatus("Аватар обновлён");
            });
          }}
        />
        <h3 className={s.sectionTitle}>Имя и контакты</h3>
        <ProfileEditor user={user} />
      </section>

      {feedback}
    </>
  );
}

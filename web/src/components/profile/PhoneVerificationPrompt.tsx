import { useEffect, useRef, useState } from "react";
import { useAuthStore } from "../../store/auth";
import { phoneVerificationApi } from "../../api/phoneVerification";
import ChatDialog from "../chat/ChatDialog";
import { usePresenting } from "../../notifications/presenting";
import PhoneVerification from "./PhoneVerification";
import { formatPhoneDisplay } from "../../utils/phone";
import s from "../SettingsView.module.css";

export default function PhoneVerificationPrompt() {
  const user = useAuthStore(st => st.user);
  const authDue = useAuthStore(st => st.phonePromptPending);
  const dismiss = useAuthStore(st => st.dismissPhonePrompt);
  const [weeklyDue, setWeeklyDue] = useState(false);
  const [proof, setProof] = useState<string>();
  /** Номер только что подтвердили: окно не пропадает молча, а показывает итог до «Готово». */
  const [verified, setVerified] = useState(false);
  const presenting = usePresenting();
  useEffect(() => {
    setWeeklyDue(false); setProof(undefined);
    if (!user || user.phone_verified_at) return;
    let active = true, inFlight = false, timer: ReturnType<typeof setTimeout>;
    let loginPromptUnclaimed = useAuthStore.getState().phonePromptPending;
    const check = () => {
      if (!active || inFlight) return;
      inFlight = true;
      clearTimeout(timer);
      const alreadyShownOnLogin = loginPromptUnclaimed || useAuthStore.getState().phonePromptPending;
      void phoneVerificationApi.reminder().then(result => {
        if (!active) return;
        loginPromptUnclaimed = false;
        if (result.due && !alreadyShownOnLogin) setWeeklyDue(true);
        timer = setTimeout(check, Math.max(1000, Date.parse(result.next_at) - Date.parse(result.server_time) + 1000));
      }).catch(() => { if (active) timer = setTimeout(check, 60_000); }).finally(() => { inFlight = false; });
    };
    const visible = () => { if (document.visibilityState === "visible") check(); };
    check(); document.addEventListener("visibilitychange", visible);
    return () => { active = false; clearTimeout(timer); document.removeEventListener("visibilitychange", visible); };
  }, [user?.id, user?.phone_verified_at]);
  const open = !presenting && !!user && !user.phone_verified_at && user.phone_discoverable !== null && (authDue || weeklyDue);
  // После звонка сервер выдаёт новую сессию, профиль приходит уже с подтверждённым номером — и окно
  // закрылось бы молча, вместе с проверкой. Номер подтвердили, пока окно было открыто, — показываем итог.
  const openFor = useRef<string | null>(null);
  useEffect(() => setVerified(false), [user?.id]);
  useEffect(() => {
    if (user && openFor.current === user.id && user.phone_verified_at) setVerified(true);
    openFor.current = open && user ? user.id : null;
  }, [open, user?.id, user?.phone_verified_at]);
  const close = () => { dismiss(); setWeeklyDue(false); setVerified(false); };
  if (verified && user?.phone_verified_at && !presenting) return <ChatDialog title="Телефон подтверждён" onClose={close}>
    <p className={s.statusOk} role="status">✓ Номер {formatPhoneDisplay(user.phone ?? "")} подтверждён</p>
    <p className={s.hint}>Теперь можно входить звонком или кодом — пароль больше не нужен.</p>
    <button type="button" className={s.primary} onClick={close}>Готово</button>
  </ChatDialog>;
  if (!open || !user) return null;
  return <ChatDialog title="Подтвердите телефон" onClose={close}>
    <p className={s.hint}>Подтвердите, что номер принадлежит вам. Это поможет защитить аккаунт и позволит входить без пароля.</p>
    <PhoneVerification centered phone={user.phone!} account proof={proof} onVerified={token => { setProof(token); setVerified(true); }} />
    <button type="button" className={s.secondary} onClick={close}>Напомнить позже</button>
  </ChatDialog>;
}

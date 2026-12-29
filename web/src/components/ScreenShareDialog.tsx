import { useState } from "react";
import { useScreenAudio } from "../store/screenAudio";
import { canCaptureScreenAudio, screenAudioHint, type ScreenMode } from "../calls/screenCapture";
import { useAuthStore } from "../store/auth";
import Dialog from "./constellation/Dialog";
import PremiumLockDialog from "./premium/PremiumLockDialog";
import { usePremiumActive } from "./premium/trial";
import s from "./constellation/Constellation.module.css";

export default function ScreenShareDialog({ onStart, onClose, quality = true, audioSupported = true }: {
  onStart: (mode: ScreenMode, shareAudio: boolean) => void; onClose: () => void;
  quality?: boolean; audioSupported?: boolean;
}) {
  const shareAudio = useScreenAudio((st) => st.shareAudio);
  const setShareAudio = useScreenAudio((st) => st.setShareAudio);
  const canShareAudio = audioSupported && canCaptureScreenAudio();
  const [mode, setMode] = useState<ScreenMode>("detail");
  const premium = usePremiumActive();
  // Гостю по ссылке Premium не предлагаем: аккаунта у него нет.
  const account = useAuthStore((st) => !!st.token);
  const [locked, setLocked] = useState(false);
  return <Dialog title="Демонстрация экрана" onClose={onClose}>
    {quality && <label className={s.label}>Качество
      <select className={s.input} value={mode} onChange={(e) => {
        const next = e.target.value as ScreenMode;
        // 1440p и 60 к/с — с Quazar Premium: без него показываем, что это даёт.
        if (next === "ultra" && !premium) setLocked(true);
        else setMode(next);
      }}>
        <option value="detail">Чётко — текст и документы</option>
        <option value="motion">Плавно — игры и видео, 30 к/с</option>
        {account && <option value="ultra">{premium ? "Максимум — 1440p, 60 к/с" : "★ Максимум — 1440p, 60 к/с (Premium)"}</option>}
      </select>
    </label>}
    {locked && <PremiumLockDialog
      title="1440p и 60 к/с — с Premium"
      text="С Quazar Premium демонстрация экрана — в 1440p и до 60 кадров в секунду: плавно и чётко сразу."
      onClose={() => setLocked(false)}
      onUpgraded={() => { setLocked(false); setMode("ultra"); }}
    />}
    <label className={s.label}>Поделиться звуком
      <select className={s.input} value={canShareAudio && shareAudio ? "yes" : "no"} disabled={!canShareAudio}
        onChange={(e) => setShareAudio(e.target.value === "yes")}>
        <option value="no">Нет</option><option value="yes">Да</option>
      </select>
    </label>
    <p className={s.hint}>{audioSupported
      ? shareAudio || !canShareAudio ? screenAudioHint() : "Зрители увидят экран без звука."
      : "Собеседник использует приложение без отдельной дорожки звука трансляции. Для передачи звука обеим сторонам нужна обновлённая веб-версия."}</p>
    <button type="button" className={s.primary} onClick={() => { onStart(mode, canShareAudio && shareAudio); onClose(); }}>
      Выбрать источник и начать
    </button>
  </Dialog>;
}

import type { VoicePresence } from "../../api/stars";
import { IconStarHeadphonesOff, IconStarMicOff } from "../icons";
import s from "./Constellation.module.css";

type Quiet = Pick<VoicePresence, "server_muted" | "mic_off" | "sound_off">;

/** Красные значки у человека в комнате: микрофон выключен, динамики выключены. Всё включено — ничего. */
export default function QuietMarks({ of, size = 15 }: { of: Quiet; size?: number }) {
  const mic = of.server_muted ? "Микрофон выключил модератор" : of.mic_off ? "Микрофон выключен" : null;
  const sound = of.sound_off ? "Динамики выключены: никого не слышит" : null;
  if (!mic && !sound) return null;
  return (
    <span className={s.quietMarks}>
      {mic && (
        <span role="img" aria-label={mic} title={mic}>
          <IconStarMicOff size={size} />
        </span>
      )}
      {sound && (
        <span role="img" aria-label={sound} title={sound}>
          <IconStarHeadphonesOff size={size} />
        </span>
      )}
    </span>
  );
}

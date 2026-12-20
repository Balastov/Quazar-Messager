import AudioDevices from "../AudioDevices";
import { HotkeysSettings, OverlaySettings } from "../constellation/VoicePanels";
import { desktop } from "../../platform/desktop";
import { overlaySupported } from "../../platform/overlay";
import NoiseSettings from "./NoiseSettings";
import StarSoundsCard from "./StarSoundsCard";
import s from "../SettingsView.module.css";

/** Звук и звонки: шумодав, устройства, горячие клавиши, оверлей (приложение для компьютера), звуки Созвездия. */
export default function CallsSection() {
  return (
    <>
      <NoiseSettings />
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Микрофон и динамики</h3>
        <AudioDevices />
      </section>
      <section className={s.card}>
        <h3 className={s.sectionTitle}>Горячие клавиши</h3>
        <HotkeysSettings />
      </section>
      {overlaySupported(desktop()) && (
        <section className={s.card}>
          <h3 className={s.sectionTitle}>Оверлей поверх окон</h3>
          <OverlaySettings />
        </section>
      )}
      <StarSoundsCard />
    </>
  );
}

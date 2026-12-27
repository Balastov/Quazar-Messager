import { useEffect, useRef, useState } from "react";
import type { RoomVideoLink, VideoState } from "../../api/roomActivities";
import { publicOrigin } from "../../platform/desktop";
import { isFromPlayer, watchUrl, type ToPlayer } from "../../watch/protocol";
import type { Status, UserAction } from "../../watch/sync";
import { videoTime } from "./roomActivityMath";
import s from "./RoomActivities.module.css";

/** Ролик со стороннего сайта. Сам плеер — на отдельной странице /watch.html: она держит общую позицию
 * и сообщает, если человек нажал паузу или перемотал прямо в плеере. */
export default function RoomLinkPlayer({ link, video, clockOffset, can, volume, muted, name, onStatus, onUser, onEnded }: {
  link: RoomVideoLink; video: VideoState; clockOffset: number; can: boolean; volume: number; muted: boolean; name: string;
  onStatus: (status: Status) => void; onUser: (action: UserAction) => void; onEnded: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const send = () => {
    const now = Date.now();
    const message: ToPlayer = { quazar: "watch", can, volume, muted,
      target: { version: video.version, playing: video.playing, position: videoTime(video, now + clockOffset), at: now } };
    frame.current?.contentWindow?.postMessage(message, publicOrigin());
  };
  const latest = useRef({ send, onStatus, onUser, onEnded });
  latest.current = { send, onStatus, onUser, onEnded };
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow || !isFromPlayer(event.data)) return;
      const message = event.data;
      if (message.type === "hello") latest.current.send();
      else if (message.type === "ended") latest.current.onEnded();
      else if (message.type === "user") latest.current.onUser({ action: message.action, position: message.position });
      else if (message.type === "status") { setStatus(message); latest.current.onStatus(message); }
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);
  useEffect(() => { latest.current.send(); }, [video.version, video.playing, video.duration, clockOffset, can, volume, muted]);
  const site = SITES[link.provider] ?? "сайта";
  const note = status?.error ? `${status.error}.` : status?.silent ? `Плеер ${site} не отвечает. Возможно, этот сайт не открывается в вашей сети.`
    : status?.tap ? "Браузер ждёт вашего нажатия: нажмите на само видео, и оно догонит остальных." : null;
  return <>
    <div className={s.videoBox}>
      <iframe ref={frame} className={s.linkFrame} title={name} src={watchUrl(publicOrigin(), link.provider, link.ref)}
        allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowFullScreen />
    </div>
    {note && <p role="status" className={s.playerNote}>{note} {!status?.tap && <a href={link.url} target="_blank" rel="noreferrer">Открыть на сайте</a>}</p>}
  </>;
}

export const SITES: Record<string, string> = { youtube: "YouTube", rutube: "Rutube", vk: "VK Видео", vimeo: "Vimeo" };

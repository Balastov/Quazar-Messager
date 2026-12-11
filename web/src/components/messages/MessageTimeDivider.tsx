import { messageTimeBoundary } from "../../chat/messageTime";
import s from "./Messages.module.css";

export default function MessageTimeDivider({ timestamp, previousTimestamp }: {
  timestamp: string;
  previousTimestamp?: string;
}) {
  const label = messageTimeBoundary(timestamp, previousTimestamp);
  if (!label) return null;

  return (
    <div className={s.timeDivider}>
      <time dateTime={timestamp}>{label}</time>
    </div>
  );
}

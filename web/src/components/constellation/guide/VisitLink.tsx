import { useState } from "react";
import Button from "../../ui/Button";
import { visitLink } from "./text";
import s from "../Constellation.module.css";
import g from "./Guide.module.css";

/** Ссылка Звезды с кнопкой «Скопировать»: одна на всех учеников. */
export default function VisitLink({ code }: { code: string }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const url = visitLink(code);
  const copy = () => navigator.clipboard.writeText(url).then(() => setCopied("yes"), () => setCopied("no"));
  return (
    <>
      <div className={g.link}>
        <input className={s.input} readOnly value={url} aria-label="Ссылка для учеников" onFocus={(e) => e.target.select()} />
        <Button look="primary" onClick={() => void copy()}>{copied === "yes" ? "Скопировано" : "Скопировать"}</Button>
      </div>
      {copied === "no" && <p className={s.hint} role="status">Браузер не дал скопировать — выделите ссылку и скопируйте её сами.</p>}
    </>
  );
}

import { useState } from "react";
import type { GuidePerson } from "../../../api/guide";
import Button from "../../ui/Button";
import { personLink } from "./text";
import s from "../Constellation.module.css";
import g from "./Guide.module.css";

/** Личная ссылка с кнопкой «Скопировать». */
export default function PersonLink({ person }: { person: GuidePerson }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const url = personLink(person.code);
  const copy = () => navigator.clipboard.writeText(url).then(() => setCopied("yes"), () => setCopied("no"));
  return (
    <>
      <div className={g.link}>
        <input className={s.input} readOnly value={url} aria-label={`Личная ссылка: ${person.name}`} onFocus={(e) => e.target.select()} />
        <Button look="primary" onClick={() => void copy()}>{copied === "yes" ? "Скопировано" : "Скопировать"}</Button>
      </div>
      {copied === "no" && <p className={s.hint} role="status">Браузер не дал скопировать — выделите ссылку и скопируйте её сами.</p>}
    </>
  );
}

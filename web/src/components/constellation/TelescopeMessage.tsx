import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, FileText, Sparkles } from "lucide-react";
import type { RegenerateMode, TelescopeChat } from "../../api/telescope";
import RegenerateButton from "./RegenerateButton";
import FormattedText, { type RenderLeaf } from "../messages/FormattedText";
import LinkifiedText from "../LinkifiedText";
import FileCard from "../messages/FileCard";
import TelescopeWaitPhrase from "./TelescopeWaitPhrase";
import t from "./TelescopeView.module.css";

type Message = TelescopeChat["messages"][number];

// «[текст](https://…)» из ответа модели — ссылка с текстом; голые адреса делает LinkifiedText.
const MD_LINK_RE = /\[([^\]\n]{1,300})\]\((https?:\/\/[^\s)]{1,2000})\)/g;

/** Обычный текст ответа: markdown-ссылки и голые адреса кликабельны, открываются в новой вкладке. */
export const telescopeLeaf: RenderLeaf = (text, key) => {
  if (!text.includes("](")) return <LinkifiedText key={key} text={text} linkClassName={t.link} />;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(MD_LINK_RE)) {
    const at = match.index ?? 0;
    if (at > last) parts.push(<LinkifiedText key={`${key}.${last}`} text={text.slice(last, at)} linkClassName={t.link} />);
    parts.push(
      <a key={`${key}.${at}`} href={match[2]} className={t.link} target="_blank" rel="noopener noreferrer nofollow"
        title={match[2]}>{match[1]}</a>
    );
    last = at + match[0].length;
  }
  if (last < text.length) parts.push(<LinkifiedText key={`${key}.${last}`} text={text.slice(last)} linkClassName={t.link} />);
  return <span key={key}>{parts}</span>;
};

function CopyAnswer({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  };
  return (
    <button type="button" className={copied ? `${t.answerAction} ${t.answerActionDone}` : t.answerAction}
      onClick={copy} aria-label={copied ? "Ответ скопирован" : "Копировать ответ"} title="Копировать ответ">
      {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
      {copied && <span>Скопировано</span>}
    </button>
  );
}

export default function TelescopeMessage({ message, modelName, phrases = [], generating, onDownload, onRegenerate }: {
  message: Message;
  /** Фразы ожидания из справочника «Чёрной дыры»: сменяют друг друга, пока ответ готовится. */
  phrases?: readonly string[];
  /** Название модели по её id из списка OWUI; если модели там нет — сам id. */
  modelName: (id: string) => string;
  /** Это последний ответ, и OWUI его ещё пишет. */
  generating: boolean;
  onDownload: (resultId: string, name: string) => Promise<void>;
  /** Есть только у последнего готового ответа: меню «Перегенерировать / Больше деталей / Меньше деталей». */
  onRegenerate?: (mode: RegenerateMode) => void;
}) {
  if (message.role === "user") {
    return (
      <article className={t.userMessage} aria-label="Ваше сообщение">
        {!!message.files?.length && (
          <ul className={t.sentFiles} aria-label="Приложенные файлы">
            {message.files.map((name, index) => (
              <li key={index}><FileText size={13} aria-hidden />{name}</li>
            ))}
          </ul>
        )}
        <div className={t.userBubble}>{message.text}</div>
      </article>
    );
  }
  const model = message.model ? modelName(message.model) : "модель не указана";
  const empty = !message.text.trim();
  return (
    <article className={t.answer} aria-label={`Ответ ИИ (${model})`} aria-busy={generating || undefined}>
      <span className={t.answerAvatar} aria-hidden><Sparkles size={15} /></span>
      <div className={t.answerBody}>
        <div className={t.answerMeta}>
          <span>{model}</span>
          {generating && <span className={t.live} role="status"><i aria-hidden />отвечает</span>}
        </div>
        {empty ? (
          generating && <span className={t.typing} aria-hidden><i /><i /><i /></span>
        ) : (
          <div className={t.answerText}>
            <FormattedText text={message.text} leaf={telescopeLeaf} headings tables />
          </div>
        )}
        {generating && <TelescopeWaitPhrase phrases={phrases} />}
        {!!message.results?.length && (
          <div className={t.results}>
            {message.results.map((result) => (
              <FileCard key={result.id} name={result.name} goneText="Документ недоступен"
                onDownload={() => onDownload(result.id, result.name)} />
            ))}
          </div>
        )}
        {!generating && (!empty || onRegenerate) && (
          <div className={t.answerActions}>
            {!empty && <CopyAnswer text={message.text} />}
            {onRegenerate && <RegenerateButton className={t.answerAction} onPick={onRegenerate} />}
          </div>
        )}
      </div>
    </article>
  );
}

import { useMemo } from "react";
import { splitLinks } from "../utils/linkify";
import { splitMentions } from "../chat/mentions";

/**
 * Чьё это @имя: меня («me»), другого участника («other») или ничьё (null — простой текст).
 * label — как показать человека вместо никнейма (utils/profile → mentionName).
 */
export type MentionKind = ((name: string) => "me" | "other" | null) & { label?: (name: string) => string | undefined };

interface Props {
  text: string;
  linkClassName?: string;
  /** Подсветка @упоминаний; без неё «@имя» — обычный текст. */
  mention?: MentionKind;
  mentionClassName?: string;
  mentionMeClassName?: string;
}

/** Текст сообщения, где ссылки кликабельны и открываются в новой вкладке, а @имена подсвечены. */
export default function LinkifiedText({ text, linkClassName, mention, mentionClassName, mentionMeClassName }: Props) {
  const parts = useMemo(() => splitLinks(text), [text]);
  return (
    <>
      {parts.map((part, i) =>
        part.type === "link" ? (
          <a
            key={i}
            href={part.href}
            className={linkClassName}
            target="_blank"
            // Открытая страница не получит доступа к вкладке мессенджера и адреса, откуда пришли.
            rel="noopener noreferrer nofollow"
          >
            {part.text}
          </a>
        ) : mention && part.text.includes("@") ? (
          splitMentions(part.text).map((p, j) => {
            const name = p.type === "mention" ? p.name : null;
            const kind = name ? mention(name) : null;
            const label = kind && name ? mention.label?.(name) : undefined;
            const shown = label && label !== name ? `@${label}` : p.text;
            return kind ? (
              <span key={`${i}-${j}`} className={kind === "me" ? `${mentionClassName} ${mentionMeClassName}` : mentionClassName}
                title={shown !== p.text ? p.text : undefined}>
                {shown}
              </span>
            ) : (
              p.text
            );
          })
        ) : (
          part.text
        )
      )}
    </>
  );
}

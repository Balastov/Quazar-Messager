import { useEffect, useRef, useState } from "react";
import { Link2 } from "lucide-react";
import Mark from "../components/constellation/Mark";
import { HELP_ARTICLES, helpArticle, helpUrl } from "./articles";
import s from "./Help.module.css";

/** Оглавление и статья: одно и то же в окне «Справка» и на открытой странице /help. */
export default function HelpContent({ articleId, onSelect }: { articleId: string; onSelect(id: string): void }) {
  const article = helpArticle(articleId);
  const [copied, setCopied] = useState(false);
  const nav = useRef<HTMLElement>(null);
  // На телефоне оглавление — лента: выбранная статья не должна прятаться за краем.
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>("[aria-current]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [article.id]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(helpUrl(article.id));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Ссылка на статью", helpUrl(article.id));
    }
  };
  return (
    <div className={s.layout}>
      <nav ref={nav} className={s.nav} aria-label="Статьи справки">
        {HELP_ARTICLES.map((a) => (
          <button key={a.id} type="button" className={a.id === article.id ? `${s.navItem} ${s.navItemOn}` : s.navItem}
            aria-current={a.id === article.id ? "page" : undefined} onClick={() => onSelect(a.id)}>
            <span className={s.navTitle}>{a.title}</span>
            <span className={s.navLead}>{a.lead}</span>
          </button>
        ))}
      </nav>
      <article className={s.article} aria-labelledby={`help-${article.id}`}>
        <div className={s.articleHead}>
          <h2 id={`help-${article.id}`} className={s.articleTitle}>{article.title}</h2>
          <button type="button" className={s.copy} onClick={() => void copy()}>
            {copied ? "Скопировано" : <><Mark icon={Link2} /> Ссылка на статью</>}
          </button>
        </div>
        <div className={s.body}>{article.body}</div>
      </article>
    </div>
  );
}

import { useEffect } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import QuazarMark from "../components/brand/QuazarMark";
import HelpContent from "../help/HelpContent";
import { helpArticle } from "../help/articles";
import { useAuthStore } from "../store/auth";
import s from "../help/Help.module.css";

/** Открытая страница справки: quazar-msg.ru/help/<статья>. Вход не нужен — ссылку можно отправить коллеге. */
export default function HelpPage() {
  const { article } = useParams();
  const navigate = useNavigate();
  const signedIn = useAuthStore((st) => !!st.token);
  const current = helpArticle(article);
  useEffect(() => {
    document.title = `${current.title} — справка Quazar`;
  }, [current.title]);
  return (
    <div className={s.page}>
      <div className={s.pageCard}>
        <header className={s.pageHeader}>
          <QuazarMark className={s.pageLogo} title="Quazar" />
          <div className={s.pageTitles}>
            <span className={s.pageTitle}>Справка Quazar</span>
            <span className={s.pageSub}>Рабочие Звёзды</span>
          </div>
          <Link className={s.pageOpen} to={signedIn ? "/" : "/auth"}>{signedIn ? "В Quazar" : "Войти"}</Link>
        </header>
        <HelpContent articleId={current.id} onSelect={(id) => navigate(`/help/${id}`)} />
      </div>
    </div>
  );
}

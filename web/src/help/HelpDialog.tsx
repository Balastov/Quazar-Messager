import { createPortal } from "react-dom";
import Dialog from "../components/constellation/Dialog";
import HelpContent from "./HelpContent";
import { useHelpStore } from "./store";
import s from "./Help.module.css";

/** «Справка» поверх приложения: открывается кнопками «?» у карты офиса, в шапке комнаты и в Звезде. */
export default function HelpDialog() {
  const article = useHelpStore((st) => st.article);
  const open = useHelpStore((st) => st.open);
  const close = useHelpStore((st) => st.close);
  if (!article) return null;
  return createPortal(
    <Dialog title="Справка · рабочие Звёзды" onClose={close} className={s.dialog}>
      <HelpContent articleId={article} onSelect={open} />
    </Dialog>,
    document.body,
  );
}

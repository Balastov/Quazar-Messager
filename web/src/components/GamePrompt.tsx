import { setGameShare, useGamesStore } from "../platform/games";
import Dialog from "./constellation/Dialog";
import c from "./constellation/Constellation.module.css";

/** Первая найденная игра: «Показывать, во что вы играете?» — один раз на компьютере. */
export default function GamePrompt() {
  const game = useGamesStore((st) => st.prompt);
  if (!game) return null;
  return (
    <Dialog title="Показывать, во что вы играете?" onClose={() => useGamesStore.setState({ prompt: null })}>
      <p className={c.hint}>
        Quazar заметил «{game}». Если включить, рядом с вашим именем будет «Играет в {game}» — его увидят
        контакты, собеседники и участники ваших Звёзд, пока вы в сети.
      </p>
      <p className={c.hint}>
        Список программ на компьютере никуда не отправляется — только название игры. Изменить можно
        в «Настройки → Статус и присутствие».
      </p>
      <div className={c.dialogActions}>
        <button type="button" className={c.secondary} onClick={() => setGameShare("off")}>Не показывать</button>
        <button type="button" className={c.primary} onClick={() => setGameShare("on")}>Показывать</button>
      </div>
    </Dialog>
  );
}

import { canOpenSms, shareInvite, smsHref } from "./invite";
import { IconStarInvite } from "../components/icons";

interface Props {
  className?: string;
  /** Короткое пояснение после копирования («Приглашение скопировано…»). */
  onNotice?: (text: string) => void;
  /** Метка для обучения (подсветка кнопки). */
  tour?: string;
  /** Короче, где мало места; полное название остаётся в подсказке. */
  label?: string;
}

/** «Пригласить друзей»: на телефоне — SMS с текстом и ссылкой, на компьютере — поделиться или скопировать. */
export default function InviteFriendsButton({ className, onNotice, tour, label = "Пригласить друзей" }: Props) {
  const content = (
    <>
      <IconStarInvite size={16} />
      <span>{label}</span>
    </>
  );
  if (canOpenSms()) {
    return (
      <a className={className} href={smsHref()} data-tour={tour} title="Пригласить друзей" aria-label="Пригласить друзей">
        {content}
      </a>
    );
  }
  return (
    <button
      type="button"
      className={className}
      data-tour={tour}
      title="Пригласить друзей"
      aria-label="Пригласить друзей"
      onClick={async () => {
        const result = await shareInvite();
        if (result === "copied") onNotice?.("Приглашение скопировано — отправьте его другу");
      }}
    >
      {content}
    </button>
  );
}

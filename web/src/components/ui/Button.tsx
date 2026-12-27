import type { ButtonHTMLAttributes } from "react";
import s from "./Button.module.css";

/**
 * Кнопка дизайн-системы: один размер и скругление на все экраны, вид — по смыслу.
 * primary — главное действие, secondary — обычное, quiet — «можно не нажимать»,
 * go — зелёная: зовёт попробовать (на экране не больше одной).
 */
export type ButtonLook = "primary" | "secondary" | "quiet" | "go";

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  look?: ButtonLook;
}

export default function Button({ look = "secondary", type = "button", className, ...rest }: Props) {
  return <button type={type} className={[s.button, s[look], className].filter(Boolean).join(" ")} {...rest} />;
}

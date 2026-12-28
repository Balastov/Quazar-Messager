import { Bug, CircleHelp, Lightbulb } from "lucide-react";
import Mark from "../constellation/Mark";
import type { TicketKind } from "../../support/ticket";

const ICONS = { idea: Lightbulb, question: CircleHelp, bug: Bug };

/** Значок типа обращения. В строках без разметки (список чатов, цитата) остаётся KIND_ICON. */
export default function KindIcon({ kind, size = 16 }: { kind: TicketKind; size?: number }) {
  return <Mark icon={ICONS[kind]} size={size} />;
}

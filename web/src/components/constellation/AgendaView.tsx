import { useEffect, useMemo, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { starsApi, type StarAsset, type StarBooking, type StarDetail } from "../../api/stars";
import { useAuthStore } from "../../store/auth";
import { useStarsStore } from "../../store/stars";
import { displayName } from "../../utils/profile";
import { formatWhen } from "../../chat/when";
import ComposerInput, { type ComposerHandle } from "../messages/ComposerInput";
import FormatBar from "../messages/FormatBar";
import type { ToggleTask } from "../messages/FormattedText";
import Dialog from "./Dialog";
import StarText from "./StarText";
import { agendaRights, setTaskLine, taskCount } from "./agenda";
import { apiError } from "./rules";
import { starMentionKind } from "./starMentions";
import { bookingRange } from "./work";
import s from "./Constellation.module.css";
import a from "./Agenda.module.css";

const NO_ASSETS: StarAsset[] = [];

export const AGENDA_PLACEHOLDER = "Темы встречи, списки и чек-листы:\n- [ ] Итоги прошлой недели\n- [ ] Бюджет";

function useStarText(detail: StarDetail) {
  const myId = useAuthStore((st) => st.user?.id);
  const assets = useStarsStore((st) => st.assets[detail.id] ?? NO_ASSETS);
  const emoji = useMemo(
    () => Object.fromEntries(assets.filter((x) => x.kind === "emoji").map((x) => [x.name, x.url])),
    [assets]
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const mention = useMemo(() => starMentionKind(detail, myId), [detail.members, detail.tags, myId]);
  return { emoji, mention };
}

/**
 * Текст повестки с галочками. Отметка видна сразу, сервер подтверждает (или возвращает как было).
 * Без права отмечать галочки только показывают, что сделано.
 */
export function AgendaText({
  detail,
  booking,
  canCheck,
  onError,
}: {
  detail: StarDetail;
  booking: StarBooking;
  canCheck: boolean;
  onError: (message: string | null) => void;
}) {
  const putBooking = useStarsStore((st) => st.putBooking);
  const { emoji, mention } = useStarText(detail);
  // Отмеченное, пока сервер не ответил: текст и версия, к которой он относится.
  const [pending, setPending] = useState<{ text: string; version: number } | null>(null);
  const shown = pending && pending.version === (booking.agenda_version ?? 0) ? pending.text : booking.agenda ?? "";

  const toggle: ToggleTask = (task, checked) => {
    onError(null);
    setPending({ text: setTaskLine(shown, task.line, checked), version: booking.agenda_version ?? 0 });
    starsApi
      .checkAgenda(detail.id, booking.id, { line: task.line, item: task.source, checked })
      .then((saved) => putBooking(detail.id, saved))
      .catch((err) => {
        onError(apiError(err, "Не удалось отметить"));
        // Повестку могли поменять — показать свежую.
        const fresh = isAxiosError(err) ? (err.response?.data?.booking as StarBooking | undefined) : undefined;
        if (fresh) putBooking(detail.id, fresh);
      })
      .finally(() => setPending(null));
  };

  return (
    <div className={a.page}>
      <StarText
        text={shown}
        emoji={emoji}
        mention={mention}
        linkClassName={s.messageLink}
        headings
        tasks
        onToggleTask={canCheck ? toggle : undefined}
      />
    </div>
  );
}

/** «3 из 5» — для заголовка свёрнутой повестки. */
export function agendaProgress(text: string): string {
  const { done, total } = taskCount(text);
  return total ? `${done} из ${total}` : "";
}

/** Повестка брони: просмотр с галочками и правка целиком (автор, модераторы, а на встрече — и главный в комнате). */
export function AgendaDialog({
  detail,
  booking: initial,
  onClose,
  startEditing = false,
}: {
  detail: StarDetail;
  booking: StarBooking;
  onClose: () => void;
  startEditing?: boolean;
}) {
  const myId = useAuthStore((st) => st.user?.id);
  const putBooking = useStarsStore((st) => st.putBooking);
  // Бронь из хранилища — чтобы видеть чужие отметки и правки, пока окно открыто.
  const booking = useStarsStore((st) => st.bookings[detail.id]?.find((b) => b.id === initial.id)) ?? initial;
  const rights = agendaRights(detail, booking, myId);
  const { emoji, mention } = useStarText(detail);
  const text = booking.agenda ?? "";
  const version = booking.agenda_version ?? 0;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [baseVersion, setBaseVersion] = useState(0);
  const [conflict, setConflict] = useState<StarBooking | null>(null);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handle = useRef<ComposerHandle | null>(null);
  // С чего начали правку — есть ли что терять при закрытии.
  const [startDraft, setStartDraft] = useState("");
  const unsaved = editing && draft !== startDraft;

  const startEdit = (from?: string) => {
    setDraft(from ?? text);
    setStartDraft(from ?? text);
    setBaseVersion(version);
    setConflict(null);
    setPreview(false);
    setError(null);
    setEditing(true);
    requestAnimationFrame(() => handle.current?.focus());
  };

  // Открыли окно «Изменить» — сразу в правку.
  const started = useRef(false);
  useEffect(() => {
    if (startEditing && rights.edit && !started.current) {
      started.current = true;
      startEdit();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startEditing, rights.edit]);

  const save = async (value: string, base: number) => {
    setSaving(true);
    setError(null);
    try {
      const saved = await starsApi.saveAgenda(detail.id, booking.id, value, base);
      putBooking(detail.id, saved);
      setConflict(null);
      setEditing(false);
    } catch (err) {
      const fresh = isAxiosError(err) && err.response?.status === 409 ? (err.response.data?.booking as StarBooking | undefined) : undefined;
      if (fresh) {
        putBooking(detail.id, fresh);
        setConflict(fresh);
      } else {
        setError(apiError(err, "Не удалось сохранить"));
      }
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    if (unsaved && !window.confirm("Выйти без сохранения? Правка пропадёт.")) return;
    setEditing(false);
    setConflict(null);
    setError(null);
  };

  const close = () => {
    if (unsaved && !window.confirm("Закрыть без сохранения? Правка повестки пропадёт.")) return;
    onClose();
  };

  const progress = agendaProgress(text);
  const meta = booking.agenda_updated_at
    ? `Изменил(а) ${displayName(detail.members.find((m) => m.user.id === booking.agenda_updated_by)?.user) ?? "бывший участник"} · ${formatWhen(booking.agenda_updated_at)}`
    : "";

  return (
    <Dialog title={`Повестка: ${booking.title}`} onClose={close} wide>
      <div className={a.wrap}>
        <div className={a.toolbar}>
          <span className={a.meta}>
            {bookingRange(booking)}
            {progress && ` · сделано ${progress}`}
            {meta && <span className={a.metaLine}>{meta}</span>}
          </span>
          {editing ? (
            <>
              <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => setPreview((p) => !p)}>
                {preview ? "Править" : "Просмотр"}
              </button>
              <button type="button" className={`${s.secondary} ${s.small}`} onClick={cancel} disabled={saving}>
                Отмена
              </button>
              <button
                type="button"
                className={`${s.primary} ${s.small}`}
                onClick={() => void save(draft, baseVersion)}
                disabled={saving || draft === text}
                title="⌘/Ctrl+S"
              >
                {saving ? "Сохраняю…" : "Сохранить"}
              </button>
            </>
          ) : (
            rights.edit && (
              <button type="button" className={`${s.primary} ${s.small}`} onClick={() => startEdit()}>
                {text ? "Изменить" : "Написать"}
              </button>
            )
          )}
        </div>
        {editing && conflict && (
          <div className={a.banner}>
            <span>
              Пока вы правили, повестку изменил(а){" "}
              {displayName(detail.members.find((m) => m.user.id === conflict.agenda_updated_by)?.user) ?? "кто-то"}.
            </span>
            <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => startEdit(conflict.agenda ?? "")}>
              Взять их версию
            </button>
            <button
              type="button"
              className={`${s.danger} ${s.small}`}
              onClick={() => void save(draft, conflict.agenda_version ?? 0)}
            >
              Сохранить мою поверх
            </button>
          </div>
        )}
        {editing && !conflict && baseVersion !== version && (
          <div className={a.banner}>Повестку только что изменили (или отметили пункт). При сохранении предложим сверить.</div>
        )}
        {error && <div className={s.error}>{error}</div>}
        {editing ? (
          <>
            {!preview && <FormatBar checklist onFormat={(kind) => handle.current?.format(kind)} />}
            {preview ? (
              <div className={a.scroll}>
                <div className={a.page}>
                  <StarText text={draft} emoji={emoji} mention={mention} linkClassName={s.messageLink} headings tasks />
                </div>
              </div>
            ) : (
              <ComposerInput
                handleRef={handle}
                className={a.editor}
                value={draft}
                onValueChange={setDraft}
                submitOnEnter={false}
                limitToViewport={false}
                maxHeight={100_000}
                maxLength={10_000}
                aria-label="Текст повестки"
                placeholder={AGENDA_PLACEHOLDER}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.code === "KeyS") {
                    e.preventDefault();
                    if (draft !== text && !saving) void save(draft, baseVersion);
                  }
                }}
              />
            )}
            <div className={a.hint}>
              - [ ] пункт чек-листа · - список · 1. по порядку · **жирный** · _курсив_ · &gt; цитата · # заголовок
            </div>
          </>
        ) : text ? (
          <div className={a.scroll}>
            <AgendaText detail={detail} booking={booking} canCheck={rights.check} onError={setError} />
          </div>
        ) : (
          <div className={s.hint}>
            Повестки нет.{rights.edit ? " Напишите темы встречи и чек-лист — на встрече пункты можно отмечать." : ""}
          </div>
        )}
        {!editing && text && !rights.check && (
          <div className={a.hint}>Отмечать пункты можно во время встречи, находясь в комнате.</div>
        )}
      </div>
    </Dialog>
  );
}

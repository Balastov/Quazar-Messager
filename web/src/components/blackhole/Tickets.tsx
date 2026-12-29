import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Image as ImageIcon, Paperclip, Pencil, X } from "lucide-react";
import { adminApi, type AdminTicket, type AdminTicketDetail, type AdminUser, type TicketFilter } from "../../api/admin";
import { socket } from "../../ws/socket";
import { AttachmentError, decryptFile, parseAlbum } from "../../attachments/image";
import { formatSize, parseFile, saveBytes, SaveError, type FileRef } from "../../attachments/file";
import FormattedText from "../messages/FormattedText";
import { parseVoice } from "../../attachments/voice";
import { parseSticker } from "../../stickers/format";
import LinkifiedText from "../LinkifiedText";
import { isReplyImage, sendTicketReply } from "../../support/adminReply";
import { messagePreview } from "../../store/stickers";
import { apiError } from "../constellation/rules";
import Mark from "../constellation/Mark";
import ChatImage from "../ChatImage";
import Button from "../ui/Button";
import KindIcon from "../support/KindIcon";
import TicketCard, { TicketStatusChip } from "../support/TicketCard";
import {
  KIND_LABEL,
  KINDS,
  STATUS_LABEL,
  STATUSES,
  TICKET_TEXT_MAX,
  parseTicket,
  type TicketKind,
} from "../../support/ticket";
import s from "./BlackHole.module.css";
import { newPasswordProblem } from "../../auth/password";
import { useAuthStore } from "../../store/auth";

import { stamp } from "./stamp";

const who = (u: AdminUser | null) =>
  u ? [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username : "удалённый аккаунт";

/** Когда создано обращение: дней назад, 0 — за всё время. */
const PERIODS = [
  { days: 0, label: "За всё время" },
  { days: 7, label: "За 7 дней" },
  { days: 30, label: "За 30 дней" },
  { days: 90, label: "За 90 дней" },
];

/** «Обращения»: предложения, вопросы и ошибки от людей; ответ уходит им в чат с Quazar_Admin_bot. */
export default function Tickets({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState<TicketFilter>("open");
  const [kind, setKind] = useState<TicketKind | "">("");
  const [days, setDays] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [tickets, setTickets] = useState<AdminTicket[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    adminApi
      .tickets(status, kind || undefined, days || undefined)
      .then(setTickets)
      .catch((err) => setError(apiError(err)));
  }, [status, kind, days]);
  useEffect(load, [load]);

  // В файл уходит всё, что подходит под фильтр, — и то, что не поместилось в список.
  const exportFile = async () => {
    setExporting(true);
    setError(null);
    try {
      const bytes = await adminApi.exportTickets(status, kind || undefined, days || undefined);
      await saveBytes(bytes, `Обращения ${new Date().toLocaleDateString("ru-RU")}.xlsx`);
    } catch (err) {
      setError(err instanceof SaveError ? err.message : apiError(err));
    } finally {
      setExporting(false);
    }
  };

  // Новое обращение, дописка или чужой ответ — список обновляется сам.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = socket.on((event) => {
      if (event.type !== "support_ticket") return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        load();
        onChange();
      }, 300);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [load, onChange]);

  return (
    <>
      <div className={s.toolbar}>
        <select className={s.select} value={status} onChange={(e) => setStatus(e.target.value as TicketFilter)}>
          <option value="open">Не готовые</option>
          {STATUSES.map((st) => (
            <option key={st} value={st}>
              {STATUS_LABEL[st]}
            </option>
          ))}
          <option value="all">Все</option>
        </select>
        <select className={s.select} value={kind} onChange={(e) => setKind(e.target.value as TicketKind | "")}>
          <option value="">Все типы</option>
          {KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        <select className={s.select} aria-label="Период" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {PERIODS.map((p) => (
            <option key={p.days} value={p.days}>
              {p.label}
            </option>
          ))}
        </select>
        <Button disabled={exporting || !tickets?.length} onClick={() => void exportFile()}>
          <Mark icon={Download} size={16} /> {exporting ? "Выгружаем…" : "Выгрузить в Excel"}
        </Button>
      </div>
      {error && <div className={s.error}>{error}</div>}
      <div className={s.list}>
        {tickets?.map((t) =>
          openId === t.id ? (
            <TicketDetail
              key={t.id}
              ticket={t}
              onClose={() => setOpenId(null)}
              onChanged={() => {
                load();
                onChange();
              }}
            />
          ) : (
            <button key={t.id} type="button" className={s.ticket} onClick={() => setOpenId(t.id)}>
              <div className={s.ticketHead}>
                <span className={s.ticketKind}>
                  <KindIcon kind={t.kind} /> {KIND_LABEL[t.kind]} · №{t.number}
                </span>
                <TicketStatusChip status={t.status} />
                {t.recovery_login && <span className={s.badge}>Восстановление пароля</span>}
                {t.unread > 0 && <span className={s.ticketNew}>новое · {t.unread}</span>}
              </div>
              <span className={s.meta}>
                {who(t.author)} {t.author && <span className={s.nick}>@{t.author.username}</span>} · {stamp(t.created_at)}
                {t.images.length > 0 && <> · <Mark icon={ImageIcon} /> {t.images.length}</>}
              </span>
              <span className={s.ticketText}>{t.text || "Картинка без текста"}</span>
            </button>
          )
        )}
        {tickets && tickets.length === 0 && <p className={s.empty}>Обращений нет</p>}
      </div>
    </>
  );
}

function TicketDetail({
  ticket,
  onClose,
  onChanged,
}: {
  ticket: AdminTicket;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<AdminTicketDetail | null>(null);
  const [reply, setReply] = useState("");
  // Картинки и файлы к ответу — уйдут вместе с ним.
  const [files, setFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Свой ответ, открытый на правку.
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const premium = useAuthStore((st) => !!st.user?.premium?.active);
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const hadUnread = useRef(ticket.unread > 0);

  useEffect(() => {
    adminApi
      .ticket(ticket.id)
      .then((d) => {
        setDetail(d);
        // Открыли — сообщения автора прочитаны, «новое» в списке гаснет.
        if (hadUnread.current) {
          hadUnread.current = false;
          onChangedRef.current();
        }
      })
      .catch((err) => setError(apiError(err)));
  }, [ticket.id]);

  useEffect(() => {
    if (detail?.password_reset_at) { setNewPassword(""); setConfirmation(""); setShowPassword(false); }
  }, [detail?.password_reset_at]);

  // Человек дописал, пока обращение открыто, — подтягиваем.
  useEffect(() => {
    const off = socket.on((event) => {
      if (event.type === "support_ticket" && event.ticket_id === ticket.id) {
        void adminApi.ticket(ticket.id).then(setDetail).catch(() => {});
      }
    });
    return () => {
      off();
    };
  }, [ticket.id]);

  const run = async (fn: () => Promise<AdminTicketDetail | null>) => {
    setBusy(true);
    setError(null);
    try {
      const next = await fn();
      if (next) setDetail(next);
      onChanged();
      return true;
    } catch (err) {
      setError(err instanceof AttachmentError ? err.message : apiError(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const current = detail ?? ticket;
  const download = (attachmentId: string) => adminApi.ticketAttachment(ticket.id, attachmentId);
  const saveFile = async (file: FileRef) => {
    try {
      const bytes = decryptFile(await download(file.id), file.key);
      if (!bytes) throw new Error("Файл не расшифровать");
      await saveBytes(bytes, file.name);
    } catch (err) {
      setError(err instanceof Error && !("response" in err) ? err.message : "Файл недоступен — возможно, удалён по сроку хранения");
    }
  };
  const canSend = !busy && (!!reply.trim() || files.length > 0);
  const send = () => {
    if (!canSend) return;
    void run(() => sendTicketReply(ticket.id, reply.trim(), files, premium)).then((ok) => {
      if (ok) {
        setReply("");
        setFiles([]);
      }
    });
  };
  const addFiles = (list: File[]) => {
    if (list.length) setFiles((prev) => [...prev, ...list].slice(0, 10));
  };
  const richText = (text: string) => (
    <span className={s.msgText}>
      <FormattedText text={text} leaf={(chunk, key) => <LinkifiedText key={key} text={chunk} linkClassName={s.link} />} />
    </span>
  );

  return (
    <div className={`${s.report} ${s.ticketOpen}`}>
      <div className={s.ticketHead}>
        <span className={s.ticketKind}>
          <KindIcon kind={current.kind} /> {KIND_LABEL[current.kind]} · №{current.number}
        </span>
        <TicketStatusChip status={current.status} />
        <button type="button" className={`${s.btn} ${s.ticketClose}`} onClick={onClose}>
          Свернуть
        </button>
      </div>
      <span className={s.meta}>
        {who(current.author)} {current.author && <span className={s.nick}>@{current.author.username}</span>}
        {current.author?.phone ? ` · ${current.author.phone}` : ""} · создано {stamp(current.created_at)}
      </span>

      {current.recovery_login && <div className={s.resetPassword}>
        <strong>Восстановление пароля</strong>
        <p className={s.meta}>Указанный логин: {current.recovery_login}. Запрос отправлен без входа в аккаунт.</p>
        {current.password_reset_at ? <p className={s.meta}>Восстановление завершено · {stamp(current.password_reset_at)}</p>
          : current.status === "done" ? <p className={s.meta}>Запрос закрыт.</p>
          : current.password_reset_allowed === false ? <p className={s.meta}>Телефон подтверждён. Вход и восстановление паролем отключены.</p>
          : detail && <form onSubmit={(event) => {
            event.preventDefault();
            const problem = newPasswordProblem(newPassword, confirmation);
            if (problem) { setError(problem); return; }
            void run(async () => {
              const result = await adminApi.assignPassword(ticket.id, newPassword, confirmation);
              if (result.access_token) await useAuthStore.getState().refreshSession(result.access_token);
              return result.ticket;
            }).then((ok) => { if (ok) { setNewPassword(""); setConfirmation(""); setShowPassword(false); } });
          }}>
            <p className={s.meta}>Назначайте пароль после проверки владельца аккаунта. Передайте новый пароль пользователю вне Quazar.</p>
            <label>Новый пароль
              <input className={s.input} type={showPassword ? "text" : "password"} value={newPassword}
                aria-label="Новый пароль пользователя" autoComplete="new-password" maxLength={72} required disabled={busy}
                onChange={(e) => setNewPassword(e.target.value)} />
            </label>
            <label>Повторите новый пароль
              <input className={s.input} type={showPassword ? "text" : "password"} value={confirmation}
                aria-label="Повторите новый пароль пользователя" autoComplete="new-password" maxLength={72} required disabled={busy}
                onChange={(e) => setConfirmation(e.target.value)} />
            </label>
            <label className={s.meta}><input type="checkbox" checked={showPassword} disabled={busy}
              onChange={(e) => setShowPassword(e.target.checked)} /> Показать пароль</label>
            {confirmation && newPassword !== confirmation && <p className={s.error} role="alert">Новые пароли не совпадают</p>}
            <button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={busy || !!newPasswordProblem(newPassword, confirmation)}>
              {busy ? "Назначаем…" : "Назначить новый пароль"}
            </button>
          </form>}
      </div>}

      <div className={s.thread}>
        {detail?.messages.map((m) => {
          const card = parseTicket(m.payload);
          const album = card ? null : parseAlbum(m.payload);
          const file = card || album ? null : parseFile(m.payload);
          const isEditing = editing?.id === m.id;
          return (
            <div key={m.id} className={m.sender === "user" ? s.msgUser : s.msgBot}>
              <span className={s.msgWho}>
                {m.sender === "user" ? who(current.author) : m.admin ? `Quazar_Admin_bot · ${who(m.admin)}` : "Quazar_Admin_bot"}
                {" · "}
                {stamp(m.created_at)}
                {m.edited_at && ` · изменено ${stamp(m.edited_at)}`}
              </span>
              {card ? (
                <TicketCard chatId={current.chat_id} ticket={card} download={download} />
              ) : album ? (
                <>
                  {album.images.map((image) => (
                    <ChatImage key={image.id} chatId={current.chat_id} image={image} download={() => download(image.id)} maxW={240} maxH={240} />
                  ))}
                  {album.text && richText(album.text)}
                </>
              ) : file ? (
                <button type="button" className={s.fileRow} onClick={() => void saveFile(file)} title="Скачать">
                  <Mark icon={Paperclip} size={16} />
                  <span className={s.fileName}>{file.name}</span>
                  <span className={s.meta}>{formatSize(file.size)} · скачать</span>
                </button>
              ) : isEditing ? (
                <>
                  <textarea
                    className={`${s.input} ${s.replyBox}`}
                    aria-label="Исправить ответ"
                    maxLength={TICKET_TEXT_MAX}
                    value={editing.text}
                    autoFocus
                    onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setEditing(null);
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && editing.text.trim() && !busy) {
                        void run(() => adminApi.editTicketReply(ticket.id, m.id, editing.text.trim())).then((ok) => ok && setEditing(null));
                      }
                    }}
                  />
                  <span className={s.actions}>
                    <button
                      type="button"
                      className={`${s.btn} ${s.btnPrimary}`}
                      disabled={busy || !editing.text.trim()}
                      onClick={() => void run(() => adminApi.editTicketReply(ticket.id, m.id, editing.text.trim())).then((ok) => ok && setEditing(null))}
                    >
                      Сохранить
                    </button>
                    <button type="button" className={s.btn} disabled={busy} onClick={() => setEditing(null)}>
                      Отмена
                    </button>
                  </span>
                </>
              ) : parseVoice(m.payload) || parseSticker(m.payload) ? (
                <span className={s.msgText}>{messagePreview(m.payload)}</span>
              ) : (
                richText(m.payload)
              )}
              {m.editable && !isEditing && (
                <button type="button" className={s.msgEdit} onClick={() => setEditing({ id: m.id, text: m.payload })}>
                  <Mark icon={Pencil} /> Изменить
                </button>
              )}
            </div>
          );
        })}
        {!detail && !error && <p className={s.empty}>Загрузка…</p>}
      </div>

      <textarea
        className={`${s.input} ${s.replyBox}`}
        placeholder="Ответ уйдёт человеку в чат с Quazar_Admin_bot. Можно вставить скриншот (Ctrl+V) или перетащить файл"
        maxLength={TICKET_TEXT_MAX}
        value={reply}
        onChange={(e) => setReply(e.target.value)}
        onPaste={(e) => {
          const pasted = Array.from(e.clipboardData.files);
          if (pasted.length) {
            e.preventDefault();
            addFiles(pasted);
          }
        }}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          addFiles(Array.from(e.dataTransfer.files));
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
        }}
      />
      {files.length > 0 && (
        <div className={s.replyFiles}>
          {files.map((f, i) => (
            <span key={`${f.name}-${i}`} className={s.replyFile}>
              <Mark icon={isReplyImage(f) ? ImageIcon : Paperclip} /> {f.name}
              <button
                type="button"
                className={s.replyFileRemove}
                aria-label={`Убрать «${f.name}»`}
                disabled={busy}
                onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
              >
                <X size={14} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        aria-label="Файлы к ответу"
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      {error && <div className={s.error}>{error}</div>}
      <div className={s.actions}>
        <button type="button" className={`${s.btn} ${s.btnPrimary}`} disabled={!canSend} onClick={send}>
          {busy ? "Отправляем…" : "Ответить"}
        </button>
        <button type="button" className={s.btn} disabled={busy} onClick={() => fileInputRef.current?.click()}>
          <Mark icon={Paperclip} size={16} /> Файл
        </button>
        <span className={s.statusSwitch} role="radiogroup" aria-label="Статус">
          {STATUSES.map((st) => (
            <button
              key={st}
              type="button"
              role="radio"
              aria-checked={current.status === st}
              className={current.status === st ? `${s.btn} ${s.btnOn}` : s.btn}
              disabled={busy || current.status === st}
              onClick={() => void run(() => adminApi.setTicketStatus(ticket.id, st))}
            >
              {STATUS_LABEL[st]}
            </button>
          ))}
        </span>
      </div>
    </div>
  );
}

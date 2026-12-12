import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { AudioLines, Check, ChevronDown, Paperclip } from "lucide-react";
import { telescopeApi, type TelescopeFileStatus, type TelescopeModel } from "../../api/telescope";
import { droppedFiles, hasFileDrag, hasLocalFileReference } from "../../attachments/fileDrop";
import { apiError } from "./rules";
import s from "./Constellation.module.css";
import t from "./TelescopeView.module.css";

const ACCEPT = [".pdf", ".docx", ".xlsx", ".txt", ".md", ".csv"];
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 5;
const STATUS: Record<TelescopeFileStatus | "uploading", string> = {
  uploading: "Загрузка",
  processing: "Обработка в OWUI",
  ready: "Готов",
  failed: "Ошибка обработки",
};

interface DraftFile {
  id: string;
  name: string;
  status: keyof typeof STATUS;
  receipt?: string;
  error?: string;
}

export default function TelescopeComposer({ starId, chatId, models, modelId, onModelChange,
  modelsLoading = false, modelsError = "", onReloadModels, disabled, disabledHint, busy, onSend }: {
  starId: string;
  chatId: string;
  models: TelescopeModel[];
  modelId: string;
  onModelChange: (modelId: string) => void;
  modelsLoading?: boolean;
  modelsError?: string;
  onReloadModels?: () => void;
  disabled: boolean;
  disabledHint?: string;
  busy: boolean;
  onSend: (text: string, receipts: string[]) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<DraftFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const [hint, setHint] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const initiallyFocused = useRef(false);
  const dragDepth = useRef(0);
  const requests = useRef(new Map<string, AbortController>());
  const selectedModel = models.find((model) => model.id === modelId);
  const locked = busy || disabled || modelsLoading || !!modelsError || !selectedModel;

  useEffect(() => {
    if (locked || initiallyFocused.current) return;
    textarea.current?.focus({ preventScroll: true });
    initiallyFocused.current = true;
  }, [locked]);

  useEffect(() => {
    const active = requests.current;
    return () => {
      active.forEach((request) => request.abort());
      active.clear();
    };
  }, []);

  const setFile = (id: string, patch: Partial<DraftFile>) => {
    setFiles((items) => items.map((item) => item.id === id ? { ...item, ...patch } : item));
  };

  const upload = async (id: string, file: File) => {
    const request = new AbortController();
    requests.current.set(id, request);
    const { signal } = request;
    try {
      const uploaded = await telescopeApi.upload(starId, chatId, file, signal);
      setFile(id, { ...uploaded, status: "processing" });
      // OWUI обрабатывает файлы в фоне. Сеть не опрашиваем после удаления вложения.
      const deadline = Date.now() + 5 * 60 * 1000;
      while (!signal.aborted && Date.now() < deadline) {
        const status = await telescopeApi.fileStatus(starId, chatId, uploaded.receipt, signal);
        if (status !== "processing") {
          setFile(id, { status });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      if (!signal.aborted) setFile(id, { status: "failed", error: "OWUI не завершил обработку за 5 минут." });
    } catch (failure) {
      if (!signal.aborted) setFile(id, { status: "failed", error: apiError(failure, "Не удалось загрузить файл.") });
    } finally {
      requests.current.delete(id);
    }
  };

  const addFiles = (selected: FileList | File[]) => {
    if (locked) return;
    const free = MAX_FILES - files.length;
    const valid = Array.from(selected).filter((file) =>
      ACCEPT.some((extension) => file.name.toLowerCase().endsWith(extension))
        && file.size > 0 && file.size <= MAX_BYTES
    );
    const batch = valid.slice(0, free).map((file) => ({ id: crypto.randomUUID(), file }));
    if (valid.length < selected.length) {
      setHint("Поддерживаются непустые PDF, DOCX, XLSX, TXT, MD и CSV до 10 МБ.");
    } else {
      setHint(valid.length > free ? "К одному сообщению можно приложить до пяти файлов." : "");
    }
    setFiles((items) => [...items, ...batch.map(({ id, file }) => ({ id, name: file.name, status: "uploading" as const }))]);
    batch.forEach(({ id, file }) => { void upload(id, file); });
  };

  const remove = (id: string) => {
    requests.current.get(id)?.abort();
    setFiles((items) => items.filter((item) => item.id !== id));
    setHint("");
  };

  const onDrop = (event: DragEvent) => {
    const data = event.dataTransfer;
    if (!hasFileDrag(data) && !hasLocalFileReference(data)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (locked) return;
    const selected = droppedFiles(data);
    if (selected.length) {
      addFiles(selected);
    } else {
      setHint("Устройство передало только путь к файлу. Нажмите на скрепку и выберите сам файл.");
    }
  };

  const notReady = files.some((file) => file.status !== "ready");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (locked || notReady || !text.trim()) return;
    const receipts = files.flatMap((file) => file.receipt ? [file.receipt] : []);
    if (await onSend(text.trim(), receipts)) {
      setText("");
      setFiles([]);
      setHint("");
    }
  };

  return (
    <form className={`${t.form} ${dragging ? t.dropActive : ""}`} onSubmit={submit}
      onDragEnter={(event) => {
        if (!hasFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        dragDepth.current++;
        if (!locked) setDragging(true);
      }}
      onDragOver={(event) => {
        if (!hasFileDrag(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = locked ? "none" : "copy";
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDrop={onDrop}>
      <div className={t.composerTopline}>
        <label className={t.modelPicker} htmlFor="telescope-model">
          <span className={t.modelGlyph}><AudioLines size={16} aria-hidden /></span>
          <span className={t.modelCaption}>Модель</span>
          <select id="telescope-model" value={modelId} onChange={(event) => onModelChange(event.target.value)}
            disabled={busy || disabled || modelsLoading || !!modelsError || !models.length} aria-label="Языковая модель">
            {!selectedModel && <option value="">{modelsLoading ? "Загрузка моделей…"
              : modelsError ? "Модели недоступны" : models.length ? "Выберите модель" : "Нет доступных моделей"}</option>}
            {models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select>
          <ChevronDown className={t.modelChevron} size={15} aria-hidden />
        </label>
        {selectedModel && <span className={t.modelAvailability}><Check size={13} aria-hidden /> Доступна вам</span>}
      </div>
      {selectedModel?.owned_by && <span className={t.messageLabel}>{selectedModel.owned_by}</span>}
      {modelsError && <div role="alert" className={s.error}>{modelsError}
        <button type="button" className={s.secondary} disabled={busy} onClick={onReloadModels}>Повторить загрузку моделей</button>
      </div>}
      <label className={t.messageLabel} htmlFor="telescope-message">Ваше сообщение</label>
      <textarea ref={textarea} id="telescope-message" value={text} onChange={(event) => setText(event.target.value)}
        disabled={locked} rows={3} maxLength={16000} />
      {files.length > 0 && (
        <ul className={t.attachments}>
          {files.map((file) => (
            <li className={t.attachment} key={file.id}>
              <span>{file.name} <small role="status">{file.error ?? STATUS[file.status]}</small></span>
              <button type="button" className={s.secondary} disabled={busy}
                aria-label={`Убрать ${file.name}`} onClick={() => remove(file.id)}>Убрать</button>
            </li>
          ))}
        </ul>
      )}
      <div className={t.actions}>
        <input ref={input} type="file" multiple hidden accept={ACCEPT.join(",")}
          onChange={(event) => {
            if (event.currentTarget.files) addFiles(event.currentTarget.files);
            event.currentTarget.value = "";
          }} />
        <button type="button" className={`${s.secondary} ${t.attachButton}`} disabled={locked || files.length >= MAX_FILES}
          onClick={() => input.current?.click()}><Paperclip size={16} aria-hidden />Прикрепить файлы</button>
        <button type="submit" className={s.primary} disabled={locked || notReady || !text.trim()}>
          {busy ? "Подождите…" : "Отправить"}
        </button>
      </div>
      {(hint || dragging) && <p className={s.hint} role="status">{hint || "Отпустите файл, чтобы прикрепить его к сообщению."}</p>}
      {disabled && <p className={s.hint} role="status">{disabledHint
        ?? "Отправка недоступна. Обновите переписку после завершения ответа в OWUI."}</p>}
    </form>
  );
}

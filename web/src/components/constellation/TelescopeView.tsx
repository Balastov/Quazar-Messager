import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { signInPenalty, telescopeApi, type RegenerateMode, type TelescopeAnswer, type TelescopeChat, type TelescopeFolder, type TelescopeModel, type TelescopePage, type TelescopePenalty, type TelescopeSession, type TelescopeSummary } from "../../api/telescope";
import { saveBytes } from "../../attachments/file";
import { ArrowLeft, ChevronDown, Folder, LogOut, RefreshCw, Telescope as TelescopeIcon } from "lucide-react";
import { apiError } from "./rules";
import TelescopeComposer from "./TelescopeComposer";
import TelescopeMessage from "./TelescopeMessage";
import TelescopeQuestionCard from "./TelescopeQuestionCard";
import TelescopeSidebar from "./TelescopeSidebar";
import TelescopeWaitPhrase from "./TelescopeWaitPhrase";
import { buildTelescopeFolders, folderOptions } from "./telescopeFolders";
import s from "./Constellation.module.css";
import t from "./TelescopeView.module.css";

export default function TelescopeView({ starId, onBack }: { starId: string; onBack?: () => void }) {
  const [session, setSession] = useState<TelescopeSession>();
  const [penalty, setPenalty] = useState<TelescopePenalty | null>(null);
  const [browse, setBrowse] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [folders, setFolders] = useState<TelescopeFolder[]>([]);
  const [models, setModels] = useState<TelescopeModel[]>([]);
  const [selectedModelId, setSelectedModelId] = useState("");
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState("");
  const [modelsCheck, setModelsCheck] = useState(0);
  const [page, setPage] = useState(1);
  const [listing, setListing] = useState<TelescopePage>();
  const [listingPending, setListingPending] = useState(false);
  const [listingError, setListingError] = useState("");
  const [chat, setChat] = useState<TelescopeChat>();
  /** Экран нового чата: папка, в которой OWUI создаст переписку (null — без папки). */
  const [draft, setDraft] = useState<{ folderId: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Сообщение ушло, а Open WebUI ещё не подтвердил его: показываем его и ждём ответ. */
  const [sending, setSending] = useState<string | null>(null);
  /** id ответа, вместо которого OWUI сейчас пишет новый вариант. */
  const [regenerating, setRegenerating] = useState<string | null>(null);
  /** Справочник фраз ожидания ответа («Чёрная дыра»). */
  const [phrases, setPhrases] = useState<string[]>([]);
  const [sessionCheck, setSessionCheck] = useState(0);
  const [error, setError] = useState("");
  const action = useRef(false);
  const conversation = useRef<HTMLElement>(null);
  const generatingChatId = chat?.generating ? chat.id : undefined;

  const messageCount = chat?.messages.length ?? 0;
  const lastText = chat?.messages[messageCount - 1]?.text.length ?? 0;
  const pinned = useRef(true);
  useLayoutEffect(() => {
    pinned.current = true;
  }, [chat?.id]);
  useLayoutEffect(() => {
    const element = conversation.current;
    // Новый ответ докручиваем, только если человек и так внизу — не отнимаем прокрутку при чтении.
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [chat?.id, messageCount, lastText, sending]);
  useEffect(() => {
    const element = conversation.current;
    if (!element) return;
    const track = () => {
      pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    };
    element.addEventListener("scroll", track, { passive: true });
    return () => element.removeEventListener("scroll", track);
  }, [chat?.id]);

  useEffect(() => {
    const controller = new AbortController();
    // Без фраз ожидание выглядит как раньше (точки), поэтому ошибку загрузки не показываем.
    telescopeApi.phrases(starId, controller.signal).then(setPhrases).catch(() => {});
    return () => controller.abort();
  }, [starId]);

  useEffect(() => {
    const controller = new AbortController();
    telescopeApi.session(starId, controller.signal).then(setSession).catch((failure) => {
      if (!controller.signal.aborted) setError(apiError(failure, "Не удалось открыть Телескоп."));
    });
    return () => controller.abort();
  }, [starId, sessionCheck]);

  useEffect(() => {
    if (!session?.connected) return;
    const controller = new AbortController();
    telescopeApi.folders(starId, controller.signal).then(setFolders).catch((failure) => {
      if (!controller.signal.aborted) setError(apiError(failure, "Не удалось загрузить папки OWUI."));
    });
    return () => controller.abort();
  }, [starId, session?.connected]);

  useEffect(() => {
    if (!session?.connected) return;
    const controller = new AbortController();
    setModelsLoading(true);
    setModelsError("");
    setModels([]);
    telescopeApi.models(starId, controller.signal).then((nextModels) => {
      if (controller.signal.aborted) return;
      setModels(nextModels);
      const normalize = (label: string) => label.toLowerCase().replace(/\s/g, "");
      const defaults = nextModels.filter((model) => [model.id, model.name]
        .some((label) => normalize(label) === normalize(session.model)));
      setSelectedModelId((current) => nextModels.some((model) => model.id === current)
        ? current : defaults.length === 1 ? defaults[0].id : "");
    }).catch((failure) => {
      if (!controller.signal.aborted) setModelsError(apiError(failure, "Не удалось загрузить модели OWUI."));
    }).finally(() => {
      if (!controller.signal.aborted) setModelsLoading(false);
    });
    return () => controller.abort();
  }, [starId, session?.connected, session?.model, modelsCheck]);

  useEffect(() => {
    if (!session?.connected) return;
    const controller = new AbortController();
    setListingPending(true);
    setListingError("");
    telescopeApi.list(starId, page, browse, folderId, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      setListing((previous) => {
        if (page === 1 || !previous) return next;
        const chats = new Map(previous.chats.map((item) => [item.id, item]));
        next.chats.forEach((item) => chats.set(item.id, item));
        return { ...next, chats: [...chats.values()] };
      });
    }).catch((failure) => {
      if (!controller.signal.aborted) setListingError(apiError(failure, "Не удалось загрузить переписки."));
    }).finally(() => {
      if (!controller.signal.aborted) setListingPending(false);
    });
    return () => controller.abort();
  }, [starId, session?.connected, page, browse, folderId]);

  useEffect(() => {
    if (!generatingChatId || busy) return;
    const controller = new AbortController();
    const deadline = Date.now() + 120_000;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const updated = await telescopeApi.open(starId, generatingChatId, controller.signal);
        if (controller.signal.aborted || action.current) return;
        setChat(updated);
        if (updated.generating && Date.now() < deadline) {
          timer = setTimeout(poll, 1800);
        } else if (updated.generating) {
          setError("Ответ ещё готовится. Нажмите «Обновить», чтобы проверить переписку.");
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(apiError(failure, "Не удалось обновить ответ. Попробуйте обновить переписку."));
      }
    };
    timer = setTimeout(poll, 1000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [starId, generatingChatId, busy]);

  // OWUI придумывает название нового чата после ответа: обновляем его и в списке.
  const chatTitle = chat?.title;
  const chatKey = chat?.id;
  useEffect(() => {
    if (!chatKey || !chatTitle) return;
    setListing((previous) => previous && previous.chats.some((item) => item.id === chatKey && item.title !== chatTitle)
      ? { ...previous, chats: previous.chats.map((item) => item.id === chatKey ? { ...item, title: chatTitle } : item) }
      : previous);
  }, [chatKey, chatTitle]);

  const folderChoices = useMemo(() => folderOptions(buildTelescopeFolders(folders, []).roots), [folders]);

  const modelName = (id: string) => models.find((model) => model.id === id)?.name ?? id;

  const perform = async (operation: () => Promise<void>, fallback: string) => {
    if (action.current) return false;
    action.current = true;
    setBusy(true);
    setError("");
    try {
      await operation();
      return true;
    } catch (failure) {
      setError(apiError(failure, fallback));
      return false;
    } finally {
      action.current = false;
      setBusy(false);
    }
  };

  const signIn = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    const remember = new FormData(form).get("remember") === "on";
    form.reset();
    setPenalty(null);
    void perform(async () => {
      try {
        await telescopeApi.signIn(starId, password, remember);
      } catch (failure) {
        const locked = signInPenalty(failure);
        if (!locked) throw failure;
        setPenalty(locked);
        return;
      }
      setSession(await telescopeApi.session(starId));
    }, "Не удалось войти в Open WebUI.");
  };

  const choose = (item: TelescopeSummary) => {
    if (item.id === chat?.id && !browse) return;
    void perform(async () => {
      if (!item.linked) await telescopeApi.link(starId, item.id);
      setChat(await telescopeApi.open(starId, item.id));
      setDraft(null);
      if (browse) {
        setListing(undefined);
        setBrowse(false);
        setFolderId(null);
        setPage(1);
      }
    }, "Не удалось открыть переписку.");
  };

  const send = async (text: string, receipts: string[]) => {
    const parentId = chat?.parent_id;
    if (!chat || !parentId || !chat.can_send || !text || !models.some((model) => model.id === selectedModelId)) return false;
    return perform(async () => {
      setSending(text);
      try {
        setChat(await telescopeApi.send(starId, chat.id, parentId, text, selectedModelId, receipts));
      } finally {
        setSending(null);
      }
    }, "Не удалось подтвердить ответ. Обновите переписку перед повтором.");
  };

  const regenerate = (messageId: string, mode: RegenerateMode) => {
    if (!chat || !chat.can_send) return;
    const modelId = models.some((model) => model.id === selectedModelId) ? selectedModelId : undefined;
    void perform(async () => {
      setRegenerating(messageId);
      try {
        setChat(await telescopeApi.regenerate(starId, chat.id, messageId, mode, modelId));
      } finally {
        setRegenerating(null);
      }
    }, "Не удалось подтвердить новый ответ. Обновите переписку перед повтором.");
  };

  const startChat = (folderId: string | null) => {
    setError("");
    setChat(undefined);
    setDraft({ folderId });
  };

  const create = async (text: string) => {
    if (!models.some((model) => model.id === selectedModelId)) return false;
    const folderId = draft?.folderId ?? null;
    return perform(async () => {
      setSending(text);
      let created: TelescopeChat;
      try {
        created = await telescopeApi.create(starId, text, selectedModelId, folderId);
      } finally {
        setSending(null);
      }
      setChat(created);
      setDraft(null);
      // Новый чат сразу в списке; название OWUI пришлёт позже — подтянем при обновлении.
      setListing((previous) => {
        const item = { id: created.id, title: created.title, linked: true, folder_id: created.folder_id };
        if (!previous) return { chats: [item], has_more: false };
        return { ...previous, chats: [item, ...previous.chats.filter((chat) => chat.id !== created.id)] };
      });
    }, "Не удалось создать чат. Проверьте список чатов в OWUI перед повтором.");
  };

  const createFolder = (name: string) => perform(async () => {
    const folder = await telescopeApi.createFolder(starId, name);
    setFolders((previous) => [...previous.filter((item) => item.id !== folder.id), folder]);
  }, "Не удалось создать папку в OWUI.");

  const answerQuestion = (answers: Record<string, TelescopeAnswer>) => {
    const prompt = chat?.question;
    if (!chat || !prompt) return;
    void perform(async () => {
      setChat(await telescopeApi.answer(starId, chat.id, prompt, answers));
    }, "Не удалось подтвердить выбор. Обновите переписку перед повтором.");
  };

  const changeBrowse = () => {
    setError("");
    setListing(undefined);
    setFolderId(null);
    setPage(1);
    setBrowse((value) => !value);
  };

  return (
    <section className={t.panel} aria-label="Телескоп">
      <header className={t.header}>
        {onBack && <button className={t.iconButton} type="button" onClick={onBack} aria-label="Назад">
          <ArrowLeft size={17} aria-hidden /></button>}
        <span className={t.brandMark} aria-hidden><TelescopeIcon size={16} /></span>
        <h2>Телескоп</h2>
        {session?.connected && <span className={t.connected} title="Вход в Open WebUI выполнен"><i aria-hidden />Open WebUI</span>}
        {session?.connected && (
          <button type="button" className={t.ghostButton} disabled={busy} onClick={() => void perform(async () => {
            await telescopeApi.signOut(starId);
            setSession({ ...session, connected: false });
            setChat(undefined);
            setDraft(null);
            setListing(undefined);
            setFolders([]);
            setModels([]);
            setSelectedModelId("");
            setBrowse(false);
            setFolderId(null);
            setPage(1);
          }, "Не удалось завершить сеанс Open WebUI.")} title="Выйти из Open WebUI"><LogOut size={15} aria-hidden />
            <span>Выйти</span></button>
        )}
      </header>
      {error && <p className={s.error} role="alert">{error}</p>}
      {!session && (!error ? <p role="status">Загрузка…</p> : (
        <button type="button" className={s.secondary} onClick={() => {
          setError("");
          setSessionCheck((value) => value + 1);
        }}>Повторить</button>
      ))}
      {session && !session.connected && (
        <form className={t.form} onSubmit={signIn}>
          {penalty && (
            <p className={s.error} role="alert">
              {penalty.text} Повторить вход можно через{" "}
              <span className={t.penalty}>{penalty.penalty}</span>
              {" "}(в {penalty.retryAt.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}).
            </p>
          )}
          <label htmlFor="telescope-password">Пароль привязанного аккаунта Open WebUI</label>
          <input id="telescope-password" name="password" type="password" autoComplete="current-password"
             required maxLength={1024} disabled={busy} />
          <label className={t.rememberMe}>
            <input type="checkbox" name="remember" disabled={busy} />
            Запомнить на всех моих устройствах
          </label>
          <p className={s.hint}>Вход сохранится для вашего аккаунта Квазара, а не только для этого устройства: на телефоне пароль OWUI вводить не придётся. Действует 20 дней с последнего использования Телескопа. Кнопка «Выйти» завершает вход на всех устройствах.</p>
          <button className={s.primary} type="submit" disabled={busy}>Войти в OWUI</button>
        </form>
      )}
      {session?.connected && (
        <div className={chat || draft ? `${t.workspace} ${t.workspaceChat}` : t.workspace}>
          <TelescopeSidebar folders={folders} listing={listing}
            active={chat && { id: chat.id, title: chat.title, folder_id: chat.folder_id, linked: true }}
            browse={browse} folderId={folderId} busy={busy} loading={listingPending} error={listingError}
            onBrowse={changeBrowse} onChoose={choose} onMore={() => setPage((value) => value + 1)}
            onNewChat={startChat} onNewFolder={createFolder} drafting={!chat && !browse}
            onFolder={(id) => {
              setListing(undefined);
              setFolderId(id);
              setPage(1);
            }} />
          {chat ? <section className={t.chatPane}>
            <div className={t.chatBar}>
              <button type="button" className={t.iconButton} disabled={busy} onClick={() => {
                setChat(undefined);
                setError("");
              }} aria-label="К перепискам" title="К перепискам"><ArrowLeft size={17} aria-hidden /></button>
              <h3 title={chat.title}>{chat.title}</h3>
              <button type="button" className={t.iconButton} disabled={busy} onClick={() => void perform(async () => {
                setChat(await telescopeApi.open(starId, chat.id));
              }, "Не удалось обновить переписку.")} aria-label="Обновить" title="Обновить переписку">
                <RefreshCw size={16} aria-hidden /></button>
            </div>
            <section ref={conversation} className={t.conversation} aria-label="Переписка">
              <div className={t.column}>
                {chat.messages.map((message, index) => (
                  <TelescopeMessage key={message.id} phrases={phrases} modelName={modelName}
                    message={regenerating === message.id
                      ? { ...message, text: "", results: [], model: selectedModelId || message.model } : message}
                    generating={regenerating === message.id || (!!chat.generating && index === chat.messages.length - 1)}
                    onRegenerate={message.role === "assistant" && index === chat.messages.length - 1
                      && chat.can_send && !busy && !chat.question ? (mode) => regenerate(message.id, mode) : undefined}
                    onDownload={async (resultId, name) => saveBytes(
                      await telescopeApi.download(starId, chat.id, message.id, resultId), name,
                    )} />
                ))}
                {sending !== null && <>
                  <TelescopeMessage message={{ id: "sending", role: "user", text: sending }} modelName={modelName}
                    phrases={phrases} generating={false} onDownload={async () => {}} />
                  <TelescopeMessage message={{ id: "answer", role: "assistant", text: "", model: selectedModelId }}
                    modelName={modelName} phrases={phrases} generating onDownload={async () => {}} />
                </>}
                {chat.generation_failed && <p className={s.error} role="alert">Open WebUI не смог завершить ответ.</p>}
                {chat.question && <TelescopeQuestionCard key={`${chat.question.message_id}:${chat.question.call_id}`}
                  prompt={chat.question} busy={busy} onAnswer={answerQuestion} />}
              </div>
            </section>
            <div className={t.dock}>
              <TelescopeComposer key={chat.id} starId={starId} chatId={chat.id} models={models}
                modelId={selectedModelId} onModelChange={setSelectedModelId}
                modelsLoading={modelsLoading} modelsError={modelsError} onReloadModels={() => setModelsCheck((value) => value + 1)}
                disabled={!chat.can_send} busy={busy} onSend={send}
                disabledHint={chat.question ? "Чтобы продолжить переписку, ответьте в карточке выше."
                  : chat.generating ? "Модель готовит ответ…" : undefined} />
            </div>
          </section> : <section className={t.chatPane} aria-label="Новый чат">
            <div className={t.chatBar}>
              <button type="button" className={`${t.iconButton} ${t.mobileOnly}`} onClick={() => setDraft(null)}
                aria-label="К перепискам" title="К перепискам"><ArrowLeft size={17} aria-hidden /></button>
              <h3>Новый чат</h3>
            </div>
            <div className={t.newChatHero}>
              <span className={t.emptyOrb} aria-hidden><TelescopeIcon size={26} /></span>
              <h4>Чем помочь?</h4>
              <p>Переписка сохранится в вашем Open WebUI, название он придумает сам.</p>
              {folders.length > 0 && (
                <label className={t.folderChip}>
                  <Folder size={14} aria-hidden />
                  <select value={draft?.folderId ?? ""} disabled={busy} aria-label="Папка нового чата"
                    onChange={(event) => setDraft({ folderId: event.target.value || null })}>
                    <option value="">Без папки</option>
                    {folderChoices.map(({ folder, level }) => (
                      <option key={folder.id} value={folder.id}>{"  ".repeat(level)}{folder.name}</option>
                    ))}
                  </select>
                  <ChevronDown size={13} aria-hidden />
                </label>
              )}
              <div className={t.heroComposer}>
                <TelescopeComposer key="new" starId={starId} chatId="" models={models}
                  modelId={selectedModelId} onModelChange={setSelectedModelId}
                  modelsLoading={modelsLoading} modelsError={modelsError} onReloadModels={() => setModelsCheck((value) => value + 1)}
                  disabled={false} busy={busy} onSend={create} allowFiles={false}
                  placeholder="Спросите что-нибудь — так начнётся новый чат" />
              </div>
              {sending !== null && <TelescopeWaitPhrase phrases={phrases} />}
            </div>
          </section>}
        </div>
      )}
    </section>
  );
}

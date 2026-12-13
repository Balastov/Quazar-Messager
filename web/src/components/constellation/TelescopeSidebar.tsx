import { useMemo, useState, type FormEvent } from "react";
import { Folder, FolderPlus, Link2, MessageSquare, Plus, SquarePen } from "lucide-react";
import type { TelescopeFolder, TelescopePage, TelescopeSummary } from "../../api/telescope";
import { buildTelescopeFolders, folderOptions, onlyLinkedFolders, type TelescopeFolderNode } from "./telescopeFolders";
import s from "./Constellation.module.css";
import t from "./TelescopeView.module.css";

interface Props {
  folders: TelescopeFolder[];
  listing?: TelescopePage;
  active?: TelescopeSummary;
  browse: boolean;
  folderId: string | null;
  busy: boolean;
  loading: boolean;
  error: string;
  onBrowse: () => void;
  onFolder: (id: string | null) => void;
  onChoose: (chat: TelescopeSummary) => void;
  onMore: () => void;
  /** Начать новый чат, сразу в папке или без неё. */
  onNewChat: (folderId: string | null) => void;
  /** Создать папку в OWUI; false — не вышло, ошибку показали выше. */
  onNewFolder: (name: string) => Promise<boolean>;
  /** Открыт экран нового чата. */
  drafting: boolean;
}

function containsChat(node: TelescopeFolderNode, chatId: string): boolean {
  return node.chats.some((chat) => chat.id === chatId) || node.children.some((child) => containsChat(child, chatId));
}

export default function TelescopeSidebar({
  folders, listing, active, browse, folderId, busy, loading, error,
  onBrowse, onFolder, onChoose, onMore, onNewChat, onNewFolder, drafting,
}: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [naming, setNaming] = useState(false);
  const [folderName, setFolderName] = useState("");

  const createFolder = async (event: FormEvent) => {
    event.preventDefault();
    const name = folderName.trim();
    if (!name || busy) return;
    if (await onNewFolder(name)) {
      setFolderName("");
      setNaming(false);
    }
  };

  const { roots, rootChats } = useMemo(() => {
    const chats = listing?.chats ?? [];
    const items = !browse && active && !chats.some((chat) => chat.id === active.id) ? [active, ...chats] : chats;
    return buildTelescopeFolders(folders, items);
  }, [folders, listing, active, browse]);

  const renderChat = (chat: TelescopeSummary) => (
    <li key={chat.id}>
      <button type="button" className={chat.id === active?.id ? s.channelActive : s.channel}
        aria-current={chat.id === active?.id ? "page" : undefined}
        disabled={busy} onClick={() => onChoose(chat)}
        title={chat.linked ? chat.title : `Подключить «${chat.title}»`}>
        <MessageSquare size={15} aria-hidden />
        <span className={s.channelName}>{chat.title}</span>
        {!chat.linked && <Plus size={15} aria-label="Подключить" />}
      </button>
    </li>
  );

  const renderFolder = (node: TelescopeFolderNode) => {
    const { folder, chats, children } = node;
    const open = !collapsed.has(folder.id);
    const currentChat = !open && active && containsChat(node, active.id) ? active : undefined;
    return (
      <li className={s.floor} key={folder.id}>
        <div className={s.floorHeader}>
          <button type="button" className={s.floorToggle} aria-expanded={open} onClick={() => {
            setCollapsed((old) => {
              const next = new Set(old);
              if (next.has(folder.id)) next.delete(folder.id);
              else next.add(folder.id);
              return next;
            });
          }}>
            <span className={open ? `${s.floorChevron} ${s.floorChevronOpen}` : s.floorChevron} aria-hidden>›</span>
            <Folder size={15} aria-hidden />
            <span className={s.floorName}>{folder.name}</span>
          </button>
          {!browse && (
            <button type="button" className={t.folderAction} disabled={busy} onClick={() => onNewChat(folder.id)}
              aria-label={`Новый чат в папке «${folder.name}»`} title="Новый чат в этой папке">
              <Plus size={14} aria-hidden />
            </button>
          )}
        </div>
        {open ? <ul className={t.folderChildren}>{children.map(renderFolder)}{chats.map(renderChat)}</ul>
          : currentChat && <ul className={t.folderChildren}>{renderChat(currentChat)}</ul>}
      </li>
    );
  };

  return (
    <nav className={t.sidebar} aria-label="Папки и чаты Телескопа">
      {!browse && (
        <div className={t.sidebarActions}>
          <button type="button" className={drafting ? `${t.newChat} ${t.newChatActive}` : t.newChat}
            disabled={busy} onClick={() => onNewChat(null)} aria-current={drafting ? "page" : undefined}>
            <SquarePen size={16} aria-hidden />Новый чат
          </button>
          <button type="button" className={t.newFolderButton} disabled={busy} aria-expanded={naming}
            onClick={() => setNaming((value) => !value)} aria-label="Новая папка" title="Новая папка в OWUI">
            <FolderPlus size={17} aria-hidden />
          </button>
        </div>
      )}
      {naming && !browse && (
        <form className={t.folderForm} onSubmit={createFolder}>
          <Folder size={15} aria-hidden />
          <input value={folderName} onChange={(event) => setFolderName(event.target.value)} maxLength={120}
            placeholder="Название папки" aria-label="Название новой папки" autoFocus disabled={busy}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setNaming(false);
                setFolderName("");
              }
            }} />
          <button type="submit" disabled={busy || !folderName.trim()}>Создать</button>
        </form>
      )}
      <button type="button" className={t.linkButton} onClick={onBrowse} disabled={busy}>
        <Link2 size={15} aria-hidden />{browse ? "К подключённым чатам" : "Подключить чаты из OWUI"}
      </button>
      {browse && folders.length > 0 && (
        <label className={t.folderSelect}>
          Папка в OWUI
          <select value={folderId ?? ""} onChange={(event) => onFolder(event.target.value || null)} disabled={busy}>
            <option value="">Все чаты</option>
            {folderOptions(roots).map(({ folder, level }) => (
              <option key={folder.id} value={folder.id}>{"  ".repeat(level)}{folder.name}</option>
            ))}
          </select>
        </label>
      )}
      {browse ? <ul className={t.tree}>{listing?.chats.map(renderChat)}</ul> : (
        <>
          <ul className={t.tree}>{onlyLinkedFolders(roots).map(renderFolder)}</ul>
          {!!rootChats.length && (
            <section aria-label="Чаты без папки">
              <div className={s.floorHeader}><span className={s.floorTitle}>Без папки</span></div>
              <ul className={t.tree}>{rootChats.map(renderChat)}</ul>
            </section>
          )}
        </>
      )}
      {error && <p className={s.error} role="alert">{error}</p>}
      {loading && <p className={s.hint} role="status">Загрузка переписок…</p>}
      {!loading && !error && !listing?.chats.length && !active && (
        <p className={s.hint}>{browse ? "Здесь пока нет переписок." : "Начните новый чат или подключите переписку из OWUI."}</p>
      )}
      {listing?.has_more && (
        <button type="button" className={s.secondary} onClick={onMore} disabled={busy || loading}>Показать ещё</button>
      )}
    </nav>
  );
}

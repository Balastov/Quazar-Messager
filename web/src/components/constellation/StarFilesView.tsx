import { hasRoomChat } from "../../store/stars";
import FileIcon from "../messages/FileIcon";
import { FolderOpen } from "lucide-react";
import Mark from "./Mark";
import { useCallback, useEffect, useRef, useState } from "react";
import { starsApi, type StarChannel, type StarDetail, type StarFileItem, type StarFilesSort } from "../../api/stars";
import { formatSize } from "../../attachments/file";
import { formatWhen } from "../../chat/when";
import { IconBack } from "../icons";
import { VideoPlayer } from "../messages/VideoPlayer";
import { downloadStarFile, isStarVideo, starVideoLoader } from "./StarFileView";
import { apiError } from "./rules";
import s from "./Constellation.module.css";
import w from "./Work.module.css";
import { useStarDisplayName } from "./StarProfiles";

type Kind = "all" | "images" | "docs";
type Order = "asc" | "desc";

/** Файлов на странице. */
export const FILES_PAGE_SIZE = 30;

const SORT_LABEL: Record<StarFilesSort, string> = {
  date: "По дате загрузки",
  size: "По объёму",
  type: "По типу",
};

/** Порядок, с которого начинается сортировка: свежие, крупные, типы по алфавиту. */
const DEFAULT_ORDER: Record<StarFilesSort, Order> = { date: "desc", size: "desc", type: "asc" };

function orderLabel(sort: StarFilesSort, order: Order): string {
  if (sort === "date") return order === "desc" ? "Сначала новые" : "Сначала старые";
  if (sort === "size") return order === "desc" ? "Сначала большие" : "Сначала маленькие";
  return order === "asc" ? "А → Я" : "Я → А";
}

/** Номера страниц для кнопок: первая, последняя и соседи текущей, пропуски — null. */
export function pageNumbers(page: number, pages: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) out.push(p);
    else if (out[out.length - 1] !== null) out.push(null);
  }
  return out;
}

/**
 * «Файлы» Звезды: всё, что отправили в Спутники, с поиском по названию.
 * С channel — вкладка «Файлы» одного Спутника: без своей шапки и выбора Спутника.
 */
export default function StarFilesView({
  detail,
  onBack,
  onOpenChannel,
  channel,
  onOpenMessage,
}: {
  detail: StarDetail;
  onBack?: () => void;
  onOpenChannel: (channel: StarChannel) => void;
  channel?: StarChannel;
  /** Во вкладке Спутника: «К сообщению» вместо «В Спутник». */
  onOpenMessage?: (file: StarFileItem) => void;
}) {
  const displayName = useStarDisplayName(detail);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [pickedChannelId, setChannelId] = useState("");
  const channelId = channel?.id ?? pickedChannelId;
  const [files, setFiles] = useState<StarFileItem[]>([]);
  const [playing, setPlaying] = useState<StarFileItem | null>(null);
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);
  const [sort, setSort] = useState<StarFilesSort>("date");
  const [order, setOrder] = useState<Order>("desc");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Спутники и чаты комнат (сервер присылает файлы только тех комнат, куда можно войти).
  const feeds = detail.channels.filter((c) => c.kind === "satellite" || hasRoomChat(c));

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  // Новый поиск, фильтр или сортировка — снова с первой страницы.
  useEffect(() => {
    setPage(1);
  }, [debounced, kind, channelId, sort, order]);

  // Ответ на устаревший запрос (фильтр сменился, пока грузилось) не перетирает новый.
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await starsApi.files(detail.id, {
        q: debounced || undefined,
        kind,
        channel_id: channelId || undefined,
        sort,
        order,
        offset: (page - 1) * FILES_PAGE_SIZE,
        limit: FILES_PAGE_SIZE,
      });
      if (id !== requestId.current) return;
      const count = res.total ?? res.files.length;
      // Страница опустела (удалили последние файлы) — на предыдущую.
      if (res.files.length === 0 && page > 1) {
        setPage(Math.max(1, Math.ceil(count / FILES_PAGE_SIZE)));
        return;
      }
      setFiles(res.files);
      setTotal(count);
      setUsage({ used: res.used_bytes, quota: res.quota_bytes });
    } catch (err) {
      if (id === requestId.current) setError(apiError(err, "Не удалось загрузить файлы"));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [detail.id, debounced, kind, channelId, sort, order, page]);

  useEffect(() => {
    void load();
  }, [load]);

  // Выделение — в пределах страницы: на другой странице и после нового списка оно сбрасывается.
  useEffect(() => {
    setSelected(new Set());
  }, [files]);

  const pages = Math.max(1, Math.ceil(total / FILES_PAGE_SIZE));
  const deletable = files.filter((f) => f.can_delete);
  const picked = deletable.filter((f) => selected.has(f.id));
  const allPicked = deletable.length > 0 && picked.length === deletable.length;
  const master = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (master.current) master.current.indeterminate = picked.length > 0 && !allPicked;
  }, [picked.length, allPicked]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () => setSelected(allPicked ? new Set() : new Set(deletable.map((f) => f.id)));

  const remove = async (targets: StarFileItem[]) => {
    if (targets.length === 0 || deleting) return;
    const question =
      targets.length === 1
        ? `Удалить файл «${targets[0].name}» вместе с сообщением, в котором его отправили? Это нельзя отменить.`
        : `Удалить выбранные файлы (${targets.length}) вместе с сообщениями, в которых их отправили? Это нельзя отменить.`;
    if (!window.confirm(question)) return;
    setDeleting(true);
    setError(null);
    try {
      await starsApi.deleteFiles(detail.id, targets.map((f) => f.id));
      await load();
    } catch (err) {
      setError(apiError(err, "Не удалось удалить"));
    } finally {
      setDeleting(false);
    }
  };

  const changeSort = (next: StarFilesSort) => {
    setSort(next);
    setOrder(DEFAULT_ORDER[next]);
  };

  const channelName = (id: string) => detail.channels.find((c) => c.id === id)?.name ?? "удалённый Спутник";

  return (
    <>
      {!channel && (
      <div className={s.channelHeader}>
        {onBack && (
          <button type="button" className={s.iconBtn} onClick={onBack} aria-label="Назад">
            <IconBack />
          </button>
        )}
        <Mark icon={FolderOpen} size={20} />
        <div className={s.channelTitle}>
          <span className={s.channelTitleName}>Файлы</span>
          <span className={s.channelTitleSub}>{detail.name} · всё, что отправили в Спутники</span>
        </div>
      </div>
      )}
      <div className={w.filesToolbar}>
        <input
          className={s.input}
          type="search"
          value={query}
          placeholder="Найти по названию"
          aria-label="Найти файл"
          onChange={(e) => setQuery(e.target.value)}
        />
        <select className={s.select} value={kind} onChange={(e) => setKind(e.target.value as Kind)} aria-label="Тип">
          <option value="all">Все файлы</option>
          <option value="docs">Документы</option>
          <option value="images">Картинки</option>
        </select>
        {!channel && (
          <select className={s.select} value={channelId} onChange={(e) => setChannelId(e.target.value)} aria-label="Спутник">
            <option value="">Все каналы</option>
            {feeds.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <select
          className={s.select}
          value={sort}
          onChange={(e) => changeSort(e.target.value as StarFilesSort)}
          aria-label="Сортировка"
        >
          {(Object.keys(SORT_LABEL) as StarFilesSort[]).map((key) => (
            <option key={key} value={key}>
              {SORT_LABEL[key]}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={`${s.secondary} ${s.small} ${w.filesOrder}`}
          onClick={() => setOrder((o) => (o === "asc" ? "desc" : "asc"))}
          title="Обратный порядок"
          aria-label={`Порядок: ${orderLabel(sort, order)}. Нажмите, чтобы обратить`}
        >
          {order === "asc" ? "↑" : "↓"} {orderLabel(sort, order)}
        </button>
      </div>
      {deletable.length > 0 && (
        <div className={w.filesBulk}>
          <label className={w.fileCheck}>
            <input
              ref={master}
              type="checkbox"
              checked={allPicked}
              onChange={toggleAll}
              aria-label={allPicked ? "Снять выделение со всех" : "Выделить все на странице"}
            />
            <span>{picked.length > 0 ? `Выбрано: ${picked.length}` : "Выделить все"}</span>
          </label>
          {picked.length > 0 && (
            <button
              type="button"
              className={`${s.danger} ${s.small}`}
              disabled={deleting}
              onClick={() => void remove(picked)}
            >
              {deleting ? "Удаление…" : `Удалить выбранные (${picked.length})`}
            </button>
          )}
        </div>
      )}
      <div className={w.filesList}>
        {error && <div className={s.error}>{error}</div>}
        {!loading && !error && files.length === 0 && (
          <div className={s.empty}>
            {debounced || (channelId && !channel) || kind !== "all"
              ? "Ничего не нашлось"
              : "Файлов пока нет. Отправьте документ в любой Спутник — «+» → «Файл» или перетащите его в окно."}
          </div>
        )}
        {files.map((f) => {
          const fileChannel = detail.channels.find((c) => c.id === f.channel_id);
          return (
            <div key={f.id} className={`${w.fileRow} ${selected.has(f.id) ? w.fileRowPicked : ""}`}>
              {deletable.length > 0 && (
                <label className={w.fileCheck}>
                  <input
                    type="checkbox"
                    checked={selected.has(f.id)}
                    disabled={!f.can_delete}
                    onChange={() => toggle(f.id)}
                    aria-label={`Выбрать «${f.name}»`}
                    title={f.can_delete ? undefined : "Нет прав удалить этот файл"}
                  />
                </label>
              )}
              <span className={w.fileIcon} aria-hidden>
                <FileIcon name={f.name} />
              </span>
              <div className={w.fileMain}>
                <span className={w.fileName} title={f.name}>
                  {f.name}
                </span>
                <span className={w.fileMeta}>
                  {formatSize(f.size)} · {displayName(f.uploader) ?? f.uploader_name ?? "бывший участник"} · {formatWhen(f.created_at)} · #
                  {channelName(f.channel_id)}
                </span>
              </div>
              {channel && onOpenMessage && f.message_id ? (
                <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => onOpenMessage(f)}>
                  К сообщению
                </button>
              ) : fileChannel && !channel && (
                <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => onOpenChannel(fileChannel)}>
                  В Спутник
                </button>
              )}
              {isStarVideo(f) && (
                <button type="button" className={`${s.secondary} ${s.small}`} onClick={() => setPlaying(f)}>
                  ▶ Смотреть
                </button>
              )}
              <button
                type="button"
                className={`${s.primary} ${s.small}`}
                onClick={() => void downloadStarFile(detail.id, f).catch((err) => setError(apiError(err, "Не удалось скачать")))}
              >
                Скачать
              </button>
              {f.can_delete && (
                <button
                  type="button"
                  className={`${s.danger} ${s.small}`}
                  disabled={deleting}
                  onClick={() => void remove([f])}
                >
                  Удалить
                </button>
              )}
            </div>
          );
        })}
        {pages > 1 && (
          <nav className={w.filesPager} aria-label="Страницы">
            <button
              type="button"
              className={`${s.secondary} ${s.small}`}
              disabled={loading || page <= 1}
              onClick={() => setPage(page - 1)}
              aria-label="Предыдущая страница"
            >
              ‹
            </button>
            {pageNumbers(page, pages).map((n, i) =>
              n === null ? (
                <span key={`gap${i}`} className={w.filesPagerGap}>
                  …
                </span>
              ) : (
                <button
                  key={n}
                  type="button"
                  className={`${n === page ? s.primary : s.secondary} ${s.small}`}
                  disabled={loading}
                  aria-current={n === page ? "page" : undefined}
                  onClick={() => setPage(n)}
                >
                  {n}
                </button>
              )
            )}
            <button
              type="button"
              className={`${s.secondary} ${s.small}`}
              disabled={loading || page >= pages}
              onClick={() => setPage(page + 1)}
              aria-label="Следующая страница"
            >
              ›
            </button>
            <span className={w.filesPagerGap}>
              {(page - 1) * FILES_PAGE_SIZE + 1}–{Math.min(page * FILES_PAGE_SIZE, total)} из {total}
            </span>
          </nav>
        )}
      </div>
      {usage && (
        <div className={w.quota}>
          Занято {formatSize(usage.used)} из {formatSize(usage.quota)}
          <div className={w.quotaBar}>
            <span style={{ width: `${Math.min(100, (usage.used / Math.max(1, usage.quota)) * 100)}%` }} />
          </div>
        </div>
      )}
      {playing && (
        <VideoPlayer
          name={playing.name}
          size={playing.size}
          load={starVideoLoader(detail.id, playing)}
          onClose={() => setPlaying(null)}
        />
      )}
    </>
  );
}

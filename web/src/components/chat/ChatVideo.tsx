import { useEffect, useState } from "react";
import { attachmentsApi } from "../../api/attachments";
import { loadImageUrl, loadVideo } from "../../attachments/cache";
import { saveBytes, type FileRef } from "../../attachments/file";
import { decryptFile } from "../../attachments/image";
import FileCard from "../messages/FileCard";
import RoundVideo from "../messages/RoundVideo";
import { VideoCover, VideoPlayer, type LoadVideo } from "../messages/VideoPlayer";

const GONE = "Файл удалён — они хранятся 30 дней";

interface Props {
  chatId: string;
  file: FileRef;
  tone?: "own" | "other";
}

/** Видео из чата: обложка (или карточка файла у старых сообщений) и просмотр прямо в Квазаре. */
export default function ChatVideo({ chatId, file, tone }: Props) {
  const [open, setOpen] = useState(false);
  const [cover, setCover] = useState<string | null>(null);
  const [coverFailed, setCoverFailed] = useState(false);
  const thumb = file.video?.thumb;

  useEffect(() => {
    if (!thumb) return;
    let alive = true;
    setCoverFailed(false);
    loadImageUrl(chatId, thumb)
      .then((u) => alive && setCover(u))
      .catch(() => alive && setCoverFailed(true));
    return () => {
      alive = false;
    };
  }, [chatId, thumb?.id, thumb?.key]);

  const download = async () => {
    const bytes = decryptFile(await attachmentsApi.download(chatId, file.id), file.key);
    if (!bytes) throw new Error("Не удалось расшифровать файл");
    await saveBytes(bytes, file.name);
  };

  // Шифротекст качается целиком (один ключ на файл), расшифровывается на устройстве.
  const load: LoadVideo = (onProgress, onDecrypting) =>
    loadVideo(
      chatId,
      file,
      (loaded, total) => {
        const size = total || file.size;
        onProgress(size ? Math.min(1, loaded / size) : null);
      },
      onDecrypting
    ).then((video) => ({ url: video.url, save: () => saveBytes(video.blob, file.name) }));

  const player = open && (
    <VideoPlayer name={file.name} size={file.size} load={load} goneText={GONE} onClose={() => setOpen(false)} />
  );

  if (thumb && !coverFailed && file.video?.round) {
    return (
      <RoundVideo
        dur={file.video.dur}
        cover={cover}
        load={async () => {
          const { url } = await loadVideo(chatId, file);
          if (!url) throw new Error("Этот формат не открыть в Квазаре");
          return url;
        }}
      />
    );
  }

  if (!thumb || coverFailed || !file.video) {
    return (
      <>
        <FileCard name={file.name} size={file.size} tone={tone} goneText={GONE} onDownload={download} onPlay={() => setOpen(true)} />
        {player}
      </>
    );
  }

  return (
    <>
      <VideoCover
        name={file.name}
        size={file.size}
        w={file.video.w}
        h={file.video.h}
        dur={file.video.dur}
        cover={cover}
        onOpen={() => setOpen(true)}
      />
      {player}
    </>
  );
}

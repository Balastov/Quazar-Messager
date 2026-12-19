import { attachmentsApi } from "../../api/attachments";
import { saveBytes, type FileRef } from "../../attachments/file";
import { decryptFile } from "../../attachments/image";
import { looksLikeVideo } from "../../attachments/video";
import FileCard from "../messages/FileCard";
import ChatVideo from "./ChatVideo";

/** Файл из чата: скачать шифротекст, расшифровать на устройстве и сохранить; видео — посмотреть. */
export default function ChatFile({ chatId, file, tone }: { chatId: string; file: FileRef; tone?: "own" | "other" }) {
  if (file.video || looksLikeVideo(file)) return <ChatVideo chatId={chatId} file={file} tone={tone} />;
  return (
    <FileCard
      name={file.name}
      size={file.size}
      tone={tone}
      goneText="Файл удалён — они хранятся 30 дней"
      onDownload={async () => {
        const bytes = decryptFile(await attachmentsApi.download(chatId, file.id), file.key);
        if (!bytes) throw new Error("Не удалось расшифровать файл");
        await saveBytes(bytes, file.name);
      }}
    />
  );
}

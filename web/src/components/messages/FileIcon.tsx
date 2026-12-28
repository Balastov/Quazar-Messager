import { FileArchive, FileChartColumn, FileCode, FileImage, FileMusic, FileText, FileVideo, Paperclip, Presentation, type LucideIcon } from "lucide-react";
import Mark from "../constellation/Mark";

const ICONS: [RegExp, LucideIcon][] = [
  [/\.(pdf|docx?|odt|rtf|pages|txt|md|log)$/i, FileText],
  [/\.(xlsx?|ods|csv|numbers)$/i, FileChartColumn],
  [/\.(pptx?|odp|key)$/i, Presentation],
  [/\.(zip|rar|7z|tar|gz|bz2|xz)$/i, FileArchive],
  [/\.(jpe?g|png|gif|webp|heic|bmp|svg|tiff?)$/i, FileImage],
  [/\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i, FileMusic],
  [/\.(mp4|mov|mkv|webm|avi)$/i, FileVideo],
  [/\.(js|ts|tsx|py|java|go|rs|c|cpp|h|json|ya?ml|sql|sh|html|css)$/i, FileCode],
];

/** Значок по типу файла; незнакомый — скрепка. */
export default function FileIcon({ name, size = 20 }: { name: string; size?: number }) {
  return <Mark icon={ICONS.find(([re]) => re.test(name))?.[1] ?? Paperclip} size={size} />;
}

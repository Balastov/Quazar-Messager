/** Данные Finder и других проводников могут содержать как File, так и только ссылку на него. */
export function hasFileDrag(data: DataTransfer): boolean {
  return data.files.length > 0 || data.types.includes("Files")
    || Array.from(data.items).some((item) => item.kind === "file");
}

export function droppedFiles(data: DataTransfer): File[] {
  const files = Array.from(data.files);
  if (files.length) return files;
  return Array.from(data.items).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}

/** Пути, которые некоторые платформы вставляют вместо байтов файла. Обычный текст и веб-ссылки сохраняются. */
export function hasLocalFileReference(data: DataTransfer): boolean {
  return ["text/uri-list", "text/plain"].some((type) =>
    data.getData(type).split(/\r?\n/).some((line) => {
      const value = line.trim().replace(/^["']|["']$/g, "");
      return /^(?:file:|content:\/\/|[a-z]:[\\/]|\\\\|\/(?:Users|Volumes|private|tmp|var|home|mnt|media|storage)\/)/i
        .test(value);
    }),
  );
}

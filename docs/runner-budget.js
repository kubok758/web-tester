// A Blob can be streamed; an HTML/JS/CSS string cannot. Budget for live
// document copies, parser/lexer buffers and per-file metadata separately
// from images, models and sound. An estimate, not a promise of free RAM.
// Checked before storing the upload AND before each protected navigation.
export function checkLaunchBudget(files, entry) {
  const MiB = 1024 * 1024;
  const deviceGiB = Number(globalThis.navigator?.deviceMemory) || 4;
  const available = Math.max(256, Math.min(2048, deviceGiB * 256)) * MiB;
  let bytes = 0, text = 0, biggestText = 0, metadata = 0;
  for (const [path, file] of files) {
    bytes += file.size;
    metadata += 2048 + 8 * path.length;
    if (path === entry || /\.(?:[cm]?js|css)$/i.test(path)) {
      text += file.size;
      biggestText = Math.max(biggestText, file.size);
    }
  }
  // 4/3 for the encoded stream, plus decoded text, transformed source,
  // intermediate UTF-16 strings and the largest parser buffer.
  if (bytes * 4/3 + 3 * text + 6 * biggestText + metadata > available) {
    throw new Error('Для безопасного запуска проекта не хватает памяти. Сократите крупные файлы или загрузите только готовую сборку сайта.');
  }
  return bytes;
}

/*
 * Offline HTML/ZIP reader. Parse the directory and validate local headers
 * BEFORE inflation. Only the directory, small headers and bounded stream
 * chunks are held in JS memory. No uploaded script is parsed as a document.
 */
const MiB = 1024 ** 2, MAX_BYTES = 2048 * MiB, MAX_ITEMS = 32768;
const INVALID = 'ZIP повреждён или загружен не полностью. Создайте архив заново.';
const TOO_BIG = 'После распаковки проект не должен превышать 2 ГиБ.';
const UNSAFE = 'В ZIP есть небезопасные пути. Архивируйте обычную папку сайта без ссылок.';
const DANGER = 'Распаковка остановлена: объём данных в ZIP растёт подозрительно быстро.';
const NO_SERVER = 'Web Tester не запускает серверы Node.js, PHP и Python. Загрузите статическую сборку сайта с index.html.';
const html = /\.html?$/i;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const fail = msg => { throw new Error(msg); };
const check = (ok, msg = INVALID) => { if (!ok) fail(msg); };
const u16 = (v, i) => v.getUint16(i, true);
const u32 = (v, i) => v.getUint32(i, true);
function u64(v, i) {
  check(i + 8 <= v.byteLength);
  const a = u32(v, i) + 2 ** 32 * u32(v, i + 4);
  check(Number.isSafeInteger(a), TOO_BIG);
  return a;
}
const bytes = (v, i, len) => new Uint8Array(v.buffer, v.byteOffset + i, len);

const crcTable = Uint32Array.from({ length: 256 }, (_, x) => {
  for (let k = 0; k < 8; k++) x = (x >>> 1) ^ ((x & 1) ? 0xedb88320 : 0);
  return x;
});
function crc32(chunk, seed = 0) {
  let n = seed ^ -1;
  for (let i = 0; i < chunk.byteLength; i++) n = (n >>> 8) ^ crcTable[(n ^ chunk[i]) & 255];
  return (n ^ -1) >>> 0;
}

async function view(file, start, length) {
  check(start >= 0 && start + length <= file.size);
  const data = await file.slice(start, start + length).arrayBuffer();
  check(data.byteLength === length);
  return new DataView(data);
}

function safePath(path, dir = false) {
  // Info-ZIP also writes "./" prefixes. Keep all other path components
  // verbatim; URLs are encoded separately by the runner.
  path = path.replace(/^(?:\.\/)+/, '');
  if (dir && !path) return '';
  if (dir && path.endsWith('/')) path = path.slice(0, -1);
  const parts = path.split('/');
  check(path.length <= 4096 && parts.length <= 96, UNSAFE);
  for (let part of parts) {
    // Refuse ambiguous traversal even through multiple URL decodes.
    for (let n = 0; ; ++n) {
      check(part && part !== '.' && part !== '..' &&
            !/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(part) &&
            !/^[a-z][a-z0-9+.-]*:/i.test(part), UNSAFE);
      if (!/%[0-9a-f]{2}/i.test(part)) break;
      check(n < 5, UNSAFE);
      part = part.replace(/%([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));
    }
  }
  return path;
}

function extraFields(v, i, end) {
  const values = new Map();
  while (i < end) {
    check(i + 4 <= end);
    const id = u16(v, i), len = u16(v, i + 2);
    i += 4;
    check(i + len <= end);
    if (id === 1 || id === 0x7075) {
      check(!values.has(id));
      values.set(id, new DataView(v.buffer, v.byteOffset + i, len));
    }
    i += len;
  }
  return values;
}

function decodeName(raw, flags, extra) {
  const unicode = extra.get(0x7075);
  if (!(flags & 0x800) && unicode && unicode.byteLength >= 5 &&
      unicode.getUint8(0) === 1 && crc32(raw) === u32(unicode, 1)) {
    // Neither the fallback name nor its Unicode replacement may escape.
    safePath(new TextDecoder().decode(raw), raw.at(-1) === 47);
    try { return utf8.decode(bytes(unicode, 5, unicode.byteLength - 5)); }
    catch { fail(INVALID); }
  }
  try { return utf8.decode(raw); }
  catch {
    check(!(flags & 0x800), INVALID);
    // Common legacy Russian Windows ZIPs use the OEM Cyrillic code page.
    try { return new TextDecoder('ibm866').decode(raw); }
    catch { fail('Не удалось прочитать имена файлов ZIP. Используйте UTF-8.'); }
  }
}

async function getDirectory(file) {
  const length = Math.min(file.size, 65535 + 22);
  const tail = await view(file, file.size - length, length);
  let i = length - 22;
  for (; i >= 0; i--) {
    if (u32(tail, i) === 0x06054b50 && i + 22 + u16(tail, i + 20) === length) break;
  }
  check(i >= 0);
  check(!u16(tail, i+4) && !u16(tail, i+6) && u16(tail, i+8) === u16(tail, i+10),
        'Многотомные ZIP не поддерживаются.');
  let count = u16(tail, i+10), lengthCD = u32(tail, i+12), start = u32(tail, i+16);
  let end = file.size - length + i;
  if (count === 0xffff || lengthCD === 0xffffffff || start === 0xffffffff || start + lengthCD !== end) {
    const locator = await view(file, end - 20, 20);
    check(u32(locator, 0) === 0x07064b50 && !u32(locator, 4) && u32(locator, 16) === 1);
    const off = u64(locator, 8), ext = await view(file, off, 56);
    check(u32(ext, 0) === 0x06064b50 && off + 12 + u64(ext, 4) === end - 20 &&
          !u32(ext, 16) && !u32(ext, 20) && u64(ext, 24) === u64(ext, 32));
    count = u64(ext, 32); lengthCD = u64(ext, 40); start = u64(ext, 48); end = off;
  }
  check(count > 0, 'ZIP пуст. Выберите архив с файлами сайта.');
  check(count <= MAX_ITEMS && lengthCD <= 32 * MiB, 'Слишком много файлов или слишком длинные имена в ZIP.');
  check(lengthCD >= count * 46 && start + lengthCD === end);
  return { dir: await view(file, start, lengthCD), start, count };
}

function readEntry(dir, i) {
  check(i + 46 <= dir.byteLength && u32(dir, i) === 0x02014b50);
  const flags = u16(dir, i+8), method = u16(dir, i+10);
  check(!(flags & 0x2041), 'ZIP с паролем не поддерживается. Снимите пароль и повторите.');
  check(!(flags & ~0x080e) && (method === 0 || method === 8),
        'Неизвестный метод сжатия. Выберите обычный ZIP (Deflate или без сжатия).');
  const rawLength = u16(dir, i+28), nameEnd = i + 46 + rawLength;
  const extraEnd = nameEnd + u16(dir, i+30), next = extraEnd + u16(dir, i+32);
  check(rawLength && rawLength <= 4096 && next <= dir.byteLength);
  const raw = bytes(dir, i+46, rawLength);
  const extra = extraFields(dir, nameEnd, extraEnd);
  const path = decodeName(raw, flags, extra);
  const type = u32(dir, i+38), madeBy = dir.getUint8(i+5);
  const mode = (madeBy === 3 || madeBy === 19) ? type >>> 28 : 0;
  check(!mode || mode === 4 || mode === 8, UNSAFE);
  const folder = path.endsWith('/') || mode === 4 || !!(type & 0x10);
  const name = safePath(path, folder);
  const zip64 = extra.get(1);
  let z = 0;
  function field(at) {
    const val = u32(dir, i + at);
    if (val !== 0xffffffff) return val;
    check(zip64);
    z += 8;
    return u64(zip64, z - 8);
  }
  const size = field(24), packed = field(20), offset = field(42);
  const disk = u16(dir, i+34);
  check(!disk || (disk === 0xffff && zip64 && zip64.byteLength >= z + 4 && !u32(zip64, z)));
  check(!folder || !size);
  check(method || size === packed);
  check(size <= MAX_BYTES, TOO_BIG);
  check(size <= 8 * MiB || size <= 350 * packed, DANGER);
  return { next, raw, flags, method, name, size, packed, offset, crc: u32(dir, i+16),
    skip: folder || /(^|\/)(__MACOSX(?:\/|$)|\.DS_Store$|\._[^/]+$)/i.test(name) };
}

// Small adjacent files share a 64 KiB header read instead of separate file I/O.
function headerReader(file) {
  let start = -1, buf;
  return async (p, len) => {
    if (!buf || p < start || p + len > start + buf.byteLength) {
      buf = await view(file, p, Math.min(file.size - p, Math.max(len, 65536)));
      start = p;
    }
    check(p + len <= start + buf.byteLength);
    return new DataView(buf.buffer, p - start, len);
  };
}

async function localEntry(read, row, limit) {
  const { offset, flags, method, raw, packed, size, crc } = row;
  check(offset + 30 + raw.length + packed <= limit);
  const head = await read(offset, 30 + raw.length);
  check(u32(head, 0) === 0x04034b50 && u16(head, 6) === flags &&
        u16(head, 8) === method && u16(head, 26) === raw.length &&
        raw.every((byte, j) => head.getUint8(j + 30) === byte));
  const len = u16(head, 28);
  row.start = offset + 30 + raw.length + len;
  const end = row.start + packed;
  check(end <= limit);
  const n = u32(head, 22), c = u32(head, 18);
  if (flags & 8) {
    const wide = n === 0xffffffff || c === 0xffffffff;
    const d = await read(end, Math.min(limit - end, wide ? 24 : 16));
    const valid = k => k + (wide ? 20 : 12) <= d.byteLength && u32(d, k) === crc &&
      (wide ? u64(d, k+4) === packed && u64(d, k+12) === size
            : u32(d, k+4) === packed && u32(d, k+8) === size);
    check(valid(0) || (d.byteLength >= 4 && u32(d, 0) === 0x08074b50 && valid(4)));
  } else {
    check(u32(head, 14) === crc);
    if (n === 0xffffffff || c === 0xffffffff) {
      const ext = extraFields(await read(row.start - len, len), 0, len).get(1);
      check(ext && (n === 0xffffffff ? u64(ext, 0) : n) === size &&
            (c === 0xffffffff ? u64(ext, n === 0xffffffff ? 8 : 0) : c) === packed);
    } else check(n === size && c === packed);
  }
}

async function restore(file, row, tick) {
  const src = file.slice(row.start, row.start + row.packed);
  let length = 0, crc = 0;
  const digest = chunk => {
    length += chunk.byteLength;
    check(length <= row.size, DANGER);
    crc = crc32(chunk, crc);
    tick(length);
  };
  let result = src;
  if (row.method === 0) {
    const reader = src.stream().getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        digest(value);
      }
    } finally { reader.releaseLock(); }
  } else {
    let decoder;
    try { decoder = new DecompressionStream('deflate-raw'); }
    catch { fail('Обновите браузер для распаковки ZIP или загрузите архив без сжатия.'); }
    // Never allocate based on a header-supplied size. Check the actual total
    // while streaming too, so forged smaller headers cannot evade the limits.
    // A native inflater may buffer a complete input chunk before handing it
    // off. Cap chunks even if the browser supplies a very large File stream.
    const limited = src.stream().pipeThrough(new TransformStream({
      transform(chunk, controller) {
        for (let i = 0; i < chunk.byteLength; i += 16384) {
          controller.enqueue(chunk.subarray(i, i + 16384));
        }
      }
    }));
    const verified = limited.pipeThrough(decoder).pipeThrough(new TransformStream({
      transform(chunk, controller) { digest(chunk); controller.enqueue(chunk); }
    }));
    try { result = await new Response(verified).blob(); }
    catch { fail(length > row.size ? DANGER : INVALID); }
  }
  check(length === row.size && result.size === length && crc === row.crc, INVALID);
  return result;
}

function rank(name) {
  if (/^index\.html?$/i.test(name)) return 0;
  if (/^(dist|build|out)\/index\.html?$/i.test(name)) return 1;
  if (/\/index\.html?$/i.test(name)) return 2;
  return 3;
}

const serverFile = /(?:^|\/)(?:server\.[cm]?js|(?:app|main|manage|wsgi|asgi|server|backend)\.py|[^/]+\.(?:php\d*|cgi|jsp|aspx?)|(?:next|nuxt)\.config\.[cm]?[jt]s)$/i;
function missingPage(names) {
  if (names.some(p => serverFile.test(p) || /(?:^|\/)(?:package\.json|requirements\.txt|[^/]+\.py)$/i.test(p))) fail(NO_SERVER);
  fail('В ZIP нет непустых HTML-страниц. Добавьте index.html или выберите архив со статической сборкой.');
}

function needsApi(text, files) {
  const refs = /(?:\bfetch\(\s*|\baxios\.(?:get|post|put|delete)\(\s*|\b(?:action|src|href)\s*=\s*)["'`]((?:\.\.\/|\.\/|\/)?(?:api(?:\/[^"'`\s]{0,384}|(?=["'`]))|[^"'`\s]{1,256}\.(?:php\d*|cgi|aspx?|jsp)\b)|https?:\/\/(?:localhost|127\.0\.0\.1)\b)/ig;
  for (const match of text.matchAll(refs)) {
    const path = match[1].replace(/^(?:\.\.?\/|\/)/, '').split(/[?#]/, 1)[0];
    if (!files.has(path)) return true;
  }
  return false;
}

async function inspect(files, entries) {
  const names = [...files.keys()];
  if (!entries.length) missingPage(names);
  let server = names.some(p => serverFile.test(p) && !/(?:^|\/)node_modules\//.test(p));
  const pkg = files.get('package.json');
  if (!server && pkg && pkg.size < 256 * 1024) {
    try {
      const def = JSON.parse(await pkg.text());
      server = /(?:^|\s)(?:node\s+|next\s+start|nuxt\s+start)/.test(def?.scripts?.start || '') ||
        Object.keys(def?.dependencies || {}).some(k => ['express','fastify','@nestjs/core','koa'].includes(k));
    } catch { /* Optional build metadata, not a requirement for a static site */ }
  }
  const warnings = new Set();
  if (server) warnings.add('В проекте есть серверный код. Здесь работают только статические файлы, без Node.js, PHP и Python.');
  // Conservative, bounded hints. Never create a live DOM from the input.
  let budget = 4 * MiB, api = false;
  const scripts = names.filter(p => /\.[cm]?js$/i.test(p) &&
    !/(?:^|\/)(?:vendor|node_modules|tests|source)\//i.test(p)).slice(0, 32);
  for (const path of [...entries.slice(0, 64), ...scripts]) {
    if (!budget) break;
    const sample = files.get(path).slice(0, Math.min(256 * 1024, budget));
    budget -= sample.size;
    const text = await sample.text();
    if (!server && !api) api = needsApi(text, files);
    if (!html.test(path)) continue;
    if (/<\?(?:php\b|=)|<%[=@-]?\s*(?:include|if|for|[a-z_$])|{%\s*(?:extends|block|url|include)\b/i.test(text)) {
      if (entries.length === 1) fail(NO_SERVER);
      warnings.add('Некоторые страницы содержат шаблоны, которые должен обработать сервер.');
    }
    if (/<script\b[^>]{0,2048}\bsrc\s*=\s*["'][^"'?#]{1,2048}\.(?:[jt]sx|ts|vue)(?:[?#"'])/i.test(text)) {
      warnings.add('Похоже на исходники. Для запуска без Node.js загрузите готовую сборку из dist или build.');
    }
  }
  if (api) warnings.add('Похоже, сайту нужен сервер. Локальный API здесь может не работать.');
  return [...warnings];
}

async function unpack(file, progress) {
  const { dir, count, start } = await getDirectory(file);
  const rows = [], seen = new Set(), regular = new Set();
  let total = 0, storedSize = 0, packed = 0, i = 0;
  for (let n = 0; n < count; n++) {
    const row = readEntry(dir, i);
    i = row.next;
    check(!seen.has(row.name), 'В ZIP повторяется путь. Удалите дубликаты файлов.');
    seen.add(row.name);
    if (!row.skip) { regular.add(row.name); storedSize += row.size; }
    total += row.size; packed += row.packed;
    check(total <= MAX_BYTES, TOO_BIG);
    rows.push(row);
  }
  check(i === dir.byteLength);
  check(total <= Math.max(64 * MiB, 250 * packed), DANGER);
  for (const path of seen) {
    for (let j = path.indexOf('/'); j !== -1; j = path.indexOf('/', j + 1)) {
      check(!regular.has(path.slice(0, j)), UNSAFE);
    }
  }
  const paths = [...regular];
  if (!paths.some(p => html.test(p))) missingPage(paths);
  let space;
  try { space = await globalThis.navigator?.storage?.estimate?.(); } catch { /* Optional estimate */ }
  if (space?.quota > 0 && Number.isFinite(space.usage)) {
    check(storedSize <= space.quota - space.usage,
          'Не хватает места в браузере для этого проекта. Удалите ненужные сайты и повторите.');
  }
  const first = paths[0].split('/');
  first.pop();
  while (first.length) {
    const prefix = first.join('/') + '/';
    if (paths.every(p => p.startsWith(prefix))) break;
    first.pop();
  }
  const cut = first.length ? first.join('/').length + 1 : 0;
  rows.sort((a, b) => a.offset - b.offset);
  const read = headerReader(file);
  for (let n = 0; n < rows.length; n++) {
    await localEntry(read, rows[n], rows[n+1]?.offset ?? start);
    progress(2 + 6 * (n + 1) / count, 'Проверяем ZIP');
  }
  const files = new Map();
  let done = 0;
  for (const row of rows) {
    const data = await restore(file, row, amount => {
      progress(8 + 90 * (done + amount) / Math.max(1, total), 'Распаковываем');
    });
    if (!row.skip) files.set(row.name.slice(cut), data);
    done += row.size;
  }
  return { files, size: storedSize };
}

/** @returns {Promise<{name:string, format:string, size:number, files:Map<string, Blob>, entries:string[], defaultEntry:string, warnings:string[]}>} */
export async function importProject(file, { onProgress } = {}) {
  const original = file?.name || '';
  const isZip = /\.zip$/i.test(original);
  check(isZip || html.test(original), 'Выберите файл .html, .htm или .zip.');
  check(file.size > 0, 'Файл пуст. Выберите другой.');
  check(file.size <= MAX_BYTES + (isZip ? 40 * MiB : 0), TOO_BIG);
  check(!original.includes('/'), UNSAFE);
  safePath(original);
  const name = original.replace(/\.[^.]*$/, '').trim() || 'Сайт';
  let last = -1;
  function progress(value, phase) {
    const now = Math.floor(value);
    if (now > last) { last = now; onProgress?.(now, phase); }
  }
  progress(0, isZip ? 'Проверяем ZIP' : 'Проверяем HTML');
  const { files, size } = isZip ? await unpack(file, progress) :
    { files: new Map([[original, file.slice(0, file.size, 'text/html')]]), size: file.size };
  progress(99, 'Проверяем страницы');
  const entries = [...files.keys()].filter(p => html.test(p) && files.get(p).size);
  entries.sort((a, b) => rank(a) - rank(b) || a.split('/').length - b.split('/').length || a.localeCompare(b, 'ru'));
  const warnings = await inspect(files, entries);
  progress(100, 'Готово');
  return { name, format: isZip ? 'ZIP' : 'HTML', size, files, entries, defaultEntry: entries[0], warnings };
}

/*
 * One database per installation path. Only metadata belongs in "projects".
 * Files are kept as Blobs, keyed by [projectId, exactArchivePath]. A read of
 * one texture never deserializes a full archive or another project's files.
 */
const base = new URL('./', import.meta.url);
const databaseName = 'web-tester:projects:' + base.pathname;
const validId = id => typeof id === 'string' && /^[a-f0-9]{48}$/.test(id);
const validPath = path => typeof path === 'string' && !/[\\\u0000]/.test(path)
  && path.split('/').every(part => part && part !== '.' && part !== '..');
const rangeFor = id => IDBKeyRange.bound([id], [id, []], false, true);
let opening;

function idbError(cause) {
  const hint = {
    QuotaExceededError: 'Не хватает места. Освободите память устройства или удалите ненужные сайты.',
    SecurityError: 'Браузер заблокировал локальное хранилище. Проверьте настройки данных сайтов.',
    VersionError: 'Хранилище обновлено. Закройте вкладки Web Tester и откройте приложение снова.',
    UnknownError: 'Браузер не смог открыть хранилище. Проверьте свободное место и доступ к данным сайтов.',
  }[cause?.name];
  return new Error(hint || 'Не удалось прочитать или сохранить проект на устройстве. Повторите попытку.', { cause });
}

function database() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      let blocked = false;
      request.onupgradeneeded = () => {
        request.result.createObjectStore('projects', { keyPath: 'id' });
        request.result.createObjectStore('files');
      };
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Закройте остальные вкладки Web Tester и повторите попытку.'));
      };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) {
          db.close();
          return;
        }
        db.onversionchange = () => { db.close(); opening = undefined; };
        db.onclose = () => { opening = undefined; };
        resolve(db);
      };
      request.onerror = () => reject(idbError(request.error));
    }).catch(err => {
      opening = undefined;
      if (err?.name === 'Error') throw err;
      throw idbError(err);
    });
  }
  return opening;
}

// Resolve only on transaction completion: even the last successful request
// can be followed by a quota failure when the transaction tries to commit.
async function transact(names, mode, perform) {
  const db = await database();
  return new Promise((resolve, reject) => {
    let tx;
    let value;
    let failure;
    const abort = err => {
      failure = err;
      try { tx.abort(); } catch { reject(idbError(err)); }
    };
    try {
      tx = db.transaction(names, mode, mode === 'readwrite' ? { durability: 'strict' } : {});
    } catch (err) {
      reject(idbError(err));
      return;
    }
    tx.oncomplete = () => resolve(value);
    tx.onerror = event => { failure ||= event.target.error; };
    tx.onabort = () => reject(idbError(failure || tx.error));
    try { perform(tx, result => { value = result; }, abort); } catch (err) { abort(err); }
  });
}

function read(store, method, key) {
  return transact(store, 'readonly', (tx, done) => {
    const req = tx.objectStore(store)[method](key);
    req.onsuccess = () => done(req.result);
  });
}

export async function listProjects() {
  const rows = await read('projects', 'getAll');
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getProject(id) {
  return validId(id) ? read('projects', 'get', id) : undefined;
}

export async function hasProject(id) {
  return validId(id) && (await read('projects', 'count', id)) !== 0;
}

export async function getFile(id, path) {
  return validId(id) && validPath(path) ? read('files', 'get', [id, path]) : undefined;
}

export async function listProjectPaths(id) {
  if (!validId(id)) return [];
  return (await read('files', 'getAllKeys', rangeFor(id))).map(key => key[1]);
}

// The sandbox receives one project's file handles, not all binary data at
// once. Page through ordered keys and values in one consistent snapshot;
// avoid an event-loop round trip for every small file or a giant IPC reply.
export async function getFiles(id) {
  if (!validId(id)) return new Map();
  return transact('files', 'readonly', (tx, done, abort) => {
    const result = new Map();
    const store = tx.objectStore('files');
    const batchSize = 256;
    const load = range => {
      const keys = store.getAllKeys(range, batchSize);
      const blobs = store.getAll(range, batchSize);
      blobs.onsuccess = () => {
        try {
          const names = keys.result;
          const values = blobs.result;
          if (names.length !== values.length) throw new Error('Invalid asset metadata');
          names.forEach((key, index) => result.set(key[1], values[index]));
          if (names.length < batchSize) { done(result); return; }
          load(IDBKeyRange.bound(names.at(-1), [id, []], true, true));
        } catch (error) { abort(error); }
      };
    };
    load(rangeFor(id));
  });
}

// Persistent storage is browser-controlled; a "false" does not prevent saves.
export async function requestPersistence() {
  try {
    const manager = navigator.storage;
    if (await manager?.persisted?.()) return true;
    return Boolean(await manager?.persist?.());
  } catch { return false; }
}

export async function saveProject(input, entry = input.defaultEntry, { onProgress } = {}) {
  const { name, format, entries, files, warnings = [] } = input;
  if (!(files instanceof Map) || !validPath(entry) || !files.has(entry) || !entries?.includes(entry)) {
    throw new Error('В проекте нет выбранной стартовой страницы.');
  }
  let size = 0;
  for (const [path, blob] of files) {
    if (!validPath(path) || !(blob instanceof Blob)) throw new Error('Проверьте пути и файлы проекта.');
    size += blob.size;
  }
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const id = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  // Only the chosen document is needed after import. A large set of pages
  // should not be loaded every time the user opens the project list.
  const metadata = { id, name, format, size, entry, warnings, createdAt: Date.now() };
  const update = percent => onProgress?.(percent, 'Сохраняем на устройстве');
  update(0);
  // One transaction atomically commits the project and every asset. Submit
  // a bounded queue so even thousands of files do not pin pending requests.
  await transact(['projects', 'files'], 'readwrite', (tx, done, abort) => {
    tx.objectStore('projects').add(metadata);
    const store = tx.objectStore('files');
    const iterator = files.entries();
    let progress = 0, saved = 0, count = 0;
    const submit = () => {
      try {
        const next = iterator.next();
        if (next.done) return;
        const [path, blob] = next.value;
        const req = store.add(blob, [id, path]);
        req.onsuccess = () => {
          saved += blob.size;
          count++;
          const percent = Math.floor(99 * (size ? saved / size : count / files.size));
          if (percent > progress) { progress = percent; update(percent); }
          submit();
        };
      } catch (error) { abort(error); }
    };
    for (let i = 0; i < Math.min(24, files.size); i++) submit();
  });
  update(100);
  return metadata;
}

export async function deleteProject(id) {
  if (!validId(id)) throw new Error('Неверный идентификатор проекта.');
  await transact(['projects', 'files'], 'readwrite', tx => {
    tx.objectStore('files').delete(rangeFor(id));
    tx.objectStore('projects').delete(id);
  });
}
export { deleteProject as removeProject };

export async function registerPWA() {
  if (!globalThis.isSecureContext || !navigator.serviceWorker || !globalThis.indexedDB) {
    throw new Error('Откройте Web Tester по HTTPS в обычной вкладке Chrome с доступом к данным сайтов.');
  }
  const sw = navigator.serviceWorker;
  const workerURL = new URL('shell-worker.js', base).href;
  // A cold start in airplane mode must not depend on a network update.
  // The browser checks the module graph again on online navigations.
  if (sw.controller?.scriptURL === workerURL && sw.getRegistration) {
    const active = await sw.getRegistration(base.href).catch(() => undefined);
    if (active?.active?.scriptURL === workerURL) return active;
  }
  const registration = await sw.register(workerURL, {
    type: 'classic', scope: base.href, updateViaCache: 'none',
  }).catch(error => {
    // Keep diagnostics local. Never log the exception object, full URLs,
    // server bodies, cookies, or any of the user's project data.
    const name = /^[A-Za-z]+Error$/.test(error?.name) ? error.name : 'Error';
    const detail = String(error?.message || '').replace(/https?:\/\/[^\s'")]+/gi, '[URL]')
      .replace(/\S+@\S+/g, '[email]').replace(/[a-z0-9_=-]{32,}/ig, '[…]')
      .replace(/[\r\n\t]/g, ' ').slice(0, 360);
    console.warn('Web Tester: Service Worker: ' + name + ': ' + detail);
    const status = /(?:http[^0-9]{0,40}|\()(\d{3})\b/i.exec(detail)?.[1];
    const code = name + (status ? ' ' + status : '');
    const hint = /content security policy|violat.*policy|worker-src/i.test(detail)
      ? 'Политика хостинга запрещает Service Worker.'
      : /MIME/i.test(detail) ? 'Сервер возвращает неверный тип файла sw.js.'
      : /redirect/i.test(detail) ? 'Сервер перенаправляет запрос sw.js.'
      : 'Проверьте HTTPS и разрешение браузера на хранение данных.';
    throw new Error('Не удалось запустить локальный сервер. ' + hint + ' (' + code + ')', { cause: error });
  });
  if (sw.controller?.scriptURL === workerURL) return registration;
  await new Promise((resolve, reject) => {
    const candidate = registration.installing || registration.waiting || registration.active;
    const finish = error => {
      clearTimeout(timer);
      sw.removeEventListener('controllerchange', check);
      candidate?.removeEventListener('statechange', check);
      if (error) reject(error); else resolve();
    };
    function check() {
      if (sw.controller?.scriptURL === workerURL) finish();
      else if (candidate?.state === 'redundant') {
        finish(new Error('Не удалось подготовить автономный запуск. Проверьте подключение и обновите страницу.'));
      }
    }
    const timer = setTimeout(() => finish(new Error(
      'Локальный сервер ещё не готов. Закройте другие вкладки Web Tester и обновите страницу.',
    )), 45000);
    sw.addEventListener('controllerchange', check);
    candidate?.addEventListener('statechange', check);
    check();
  });
  return registration;
}

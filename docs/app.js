// Browser-local project controller. The app never evaluates project code.
import { importProject } from './import.js';
import { checkLaunchBudget } from './runner-budget.js';
import {
  listProjects as readList, saveProject, deleteProject,
  registerPWA, requestPersistence,
} from './storage.js?build=04';

let ready;
export function init() {
  if (!ready) {
    ready = Promise.resolve().then(() => registerPWA()).catch(error => {
      ready = undefined;
      throw error;
    });
  }
  return ready;
}

export async function listProjects() {
  return readList();
}

// Generate a real navigable URL before the tap. No script needs a reference
// to the opened window (nor do we lose popup permissions to an async task).
export function linkFor(project) {
  const {id, entry} = project;
  if (!/^[a-f0-9]{48}$/.test(id) || typeof entry !== 'string' ||
      entry.split('/').some(part => !part || part === '.' || part === '..' || /[\\\0]/.test(part))) {
    throw new Error('Путь повреждён. Удалите сайт и загрузите его заново.');
  }
  const route = entry.split('/').map(encodeURIComponent).join('/');
  return new URL('./run/' + id + '/' + route, import.meta.url).href;
}

export async function importFile(file, {onProgress, chooseEntry} = {}) {
  await init();
  // Persistence is best-effort; ordinary IndexedDB storage is sufficient.
  void Promise.resolve().then(() => requestPersistence()).catch(() => {});
  const progress = (from, to) => (value, label) => {
    const n = Math.round(from + Math.min(100, Math.max(0, Number(value) || 0)) * (to - from) / 100);
    onProgress?.(n, label);
  };
  const draft = await importProject(file, {onProgress: progress(0, 85)});
  const entry = draft.entries.length > 1
    ? await chooseEntry?.(draft.entries, draft.defaultEntry)
    : draft.defaultEntry;
  if (!entry) return null;
  if (!draft.entries.includes(entry) || !draft.files.has(entry)) {
    throw new Error('Не удалось найти выбранную страницу в архиве.');
  }
  checkLaunchBudget(draft.files, entry);
  onProgress?.(85, 'Сохраняем на устройстве');
  const saved = await saveProject(draft, entry, {onProgress: progress(85, 100)});
  onProgress?.(100, 'Готово');
  return saved;
}

export async function removeProject(id) {
  return deleteProject(id);
}

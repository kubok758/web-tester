// Only the manager's own modules are loaded here. Project text, paths and
// diagnostic messages are never interpreted as HTML.
const byId = id => document.getElementById(id);
const upload = byId('upload');
const fileInput = byId('file');
const drop = byId('drop');
const projects = byId('projects');
const empty = byId('empty');
const count = byId('count');
const notice = byId('notice');
const install = byId('install');
const status = byId('status');

let app, promptEvent;
let ready = false;
let busy = false;
let version = 0;
let rendered = null;

const standalone = window.matchMedia('(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)');
let installed = false;
function updateInstallButton() {
  install.hidden = installed || standalone.matches || !!navigator.standalone;
}
updateInstallButton();
standalone.addEventListener?.('change', updateInstallButton);
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  promptEvent = event;
  installed = false;
  updateInstallButton();
});
window.addEventListener('appinstalled', () => {
  promptEvent = null;
  installed = true;
  updateInstallButton();
});

function installInstructions() {
  const agent = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(agent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  byId('steps').textContent = ios
    ? 'Откройте эту страницу в Safari, нажмите «Поделиться» и выберите «На экран Домой».'
    : /Android/.test(agent)
      ? 'Откройте эту страницу в Chrome. В меню ⋮ выберите «Добавить на главный экран», затем «Установить».'
      : 'В Chrome или Edge нажмите значок установки в адресной строке. Если значка нет, проверьте меню браузера.';
  byId('installDialog').showModal();
}
install.addEventListener('click', async () => {
  const prompt = promptEvent;
  if (!prompt) return installInstructions();
  promptEvent = null;
  install.disabled = true;
  try {
    await prompt.prompt();
    if ((await prompt.userChoice).outcome === 'accepted') installed = true;
  } catch {
    // The browser may have already used or expired this prompt.
    installInstructions();
  } finally {
    install.disabled = false;
    updateInstallButton();
  }
});

function formatSize(bytes) {
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let n = Math.max(0, Number(bytes) || 0), i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return n.toLocaleString('ru-RU', { maximumFractionDigits: n >= 100 ? 0 : 1 }) + ' ' + units[i];
}

function messageOf(error, fallback) {
  if (error?.name === 'QuotaExceededError') return 'Недостаточно места. Удалите ненужные сайты или освободите память устройства.';
  const message = error?.message;
  return typeof message === 'string' && /[А-Яа-яЁё]/.test(message) ? message : fallback;
}

function report(message = '') {
  notice.textContent = message;
  notice.hidden = !message;
  if (message) notice.scrollIntoView({ block: 'nearest' });
}

function setBusy(value) {
  busy = value;
  upload.disabled = !ready || busy;
  for (const button of projects.querySelectorAll('.delete')) button.disabled = busy;
}

function setProgress(percent, phase) {
  const value = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  const label = byId('phase');
  const next = phase || 'Подготовка';
  if (label.textContent !== next) label.textContent = next;
  byId('percent').textContent = value + '%';
  byId('progress').value = value;
}

function dialogChoice(dialog) {
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    dialog.showModal();
  });
}
for (const cancel of document.querySelectorAll('.cancel')) {
  cancel.addEventListener('click', () => cancel.closest('dialog').close('cancel'));
}

async function chooseEntry(entries, defaultEntry) {
  setProgress(byId('progress').value, 'Выбор страницы');
  const container = byId('entries');
  const dialog = byId('entryDialog');
  const selected = Math.max(0, entries.indexOf(defaultEntry));
  const options = document.createDocumentFragment();
  // Avoid thousands of full layout rows on archives with large page trees.
  if (entries.length > 80) {
    const select = document.createElement('select');
    select.name = 'entry';
    select.setAttribute('aria-label', 'Стартовая страница');
    entries.forEach((path, i) => select.add(new Option(path, String(i), false, i === selected)));
    options.append(select);
  } else {
    entries.forEach((path, i) => {
      const row = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'entry';
      radio.value = String(i);
      radio.checked = i === selected;
      const name = document.createElement('bdi');
      name.textContent = path;
      row.append(radio, name);
      options.append(row);
    });
  }
  container.replaceChildren(options);
  const result = dialogChoice(dialog);
  const initial = container.querySelector(':checked:not(option), select');
  initial?.focus({ preventScroll: true });
  initial?.scrollIntoView({ block: 'nearest' });
  const confirmed = await result;
  const value = new FormData(dialog.querySelector('form')).get('entry');
  container.replaceChildren();
  return confirmed && value !== null ? entries[Number(value)] : null;
}

// Several exports are often all called "index.html". Disambiguate them in
// the list without renaming stored files or shadowing an actual "index (2)".
function displayNames(list) {
  const keyOf = name => name.normalize('NFC').toLowerCase();
  const taken = new Set(list.map(p => keyOf(p.name)));
  const next = new Map();
  const names = new Map();
  for (let i = list.length - 1; i >= 0; i--) {
    const { id, name } = list[i];
    const key = keyOf(name);
    let number = next.get(key) || 1;
    let label = name;
    if (number > 1) {
      while (taken.has(keyOf(name + ' (' + number + ')'))) number++;
      label += ' (' + number + ')';
      taken.add(keyOf(label));
    }
    next.set(key, number + 1);
    names.set(id, label);
  }
  return names;
}

function projectRow(project, label) {
  const row = byId('row').content.firstElementChild.cloneNode(true);
  const title = row.querySelector('h3');
  const remove = row.querySelector('.delete');
  const open = row.querySelector('.open');
  const warnings = Array.isArray(project.warnings) ? project.warnings.filter(Boolean) : [];
  const format = project.format === 'ZIP' ? 'ZIP' : 'HTML';
  row.dataset.format = format;
  row.dataset.id = project.id;
  title.querySelector('bdi').textContent = label;
  title.title = label;
  title.id = 'site-' + project.id;
  open.setAttribute('aria-describedby', title.id);
  row.querySelector('.format').textContent = format;
  row.querySelector('.size').textContent = formatSize(project.size);
  try {
    open.href = app.linkFor(project);
  } catch (error) {
    open.hidden = true;
    warnings.push(messageOf(error, 'Не удалось подготовить адрес сайта. Загрузите файл заново.'));
  }
  if (warnings.length) {
    const note = row.querySelector('.warning');
    note.textContent = warnings.join('\n');
    note.hidden = false;
  }
  remove.setAttribute('aria-label', 'Удалить сайт «' + label + '»');
  remove.disabled = busy;
  remove.addEventListener('click', () => removeSite(project, label));
  return row;
}

async function refresh() {
  const current = ++version;
  const list = await app.listProjects();
  if (current !== version) return;
  // Metadata is immutable. Keep focus and scroll when returning from another tab.
  const key = list.map(p => p.id).join(':');
  if (key === rendered) return;
  const rows = document.createDocumentFragment();
  const names = displayNames(list);
  for (const project of list) rows.append(projectRow(project, names.get(project.id)));
  projects.replaceChildren(rows);
  empty.hidden = !!list.length;
  count.hidden = !list.length;
  count.textContent = String(list.length);
  rendered = key;
}

async function removeSite(project, label) {
  if (busy) return;
  byId('deleteName').textContent = label;
  if (!await dialogChoice(byId('deleteDialog'))) return;
  setBusy(true);
  report();
  const index = [...projects.children].findIndex(node => node.dataset.id === project.id);
  let removed = false;
  try {
    await app.removeProject(project.id);
    await refresh();
    status.textContent = 'Сайт «' + label + '» удалён.';
    removed = true;
  } catch (error) {
    report(messageOf(error, 'Не удалось удалить сайт. Обновите страницу и попробуйте снова.'));
  } finally {
    setBusy(false);
    if (removed) {
      const neighbor = projects.children[Math.min(index, projects.children.length - 1)];
      (neighbor?.querySelector('.delete') || upload).focus({ preventScroll: true });
    }
  }
}

async function load(files) {
  if (!ready || busy || !files.length || document.querySelector('dialog[open]')) return;
  if (files.length > 1) return report('Выберите один HTML-файл или ZIP-архив.');
  const file = files[0];
  setBusy(true);
  report();
  setProgress(0, 'Подготовка');
  upload.hidden = true;
  byId('hint').hidden = true;
  byId('importStatus').hidden = false;
  drop.setAttribute('aria-busy', 'true');
  try {
    const saved = await app.importFile(file, { onProgress: setProgress, chooseEntry });
    if (saved) {
      await refresh();
      const row = [...projects.children].find(node => node.dataset.id === saved.id);
      const label = row?.querySelector('h3')?.textContent || saved.name;
      status.textContent = 'Сайт «' + label + '» сохранён.';
      row?.querySelector('.open')?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
    }
  } catch (error) {
    report(messageOf(error, 'Не удалось загрузить сайт. Проверьте файл и попробуйте снова.'));
  } finally {
    drop.removeAttribute('aria-busy');
    byId('importStatus').hidden = true;
    upload.hidden = false;
    byId('hint').hidden = false;
    setBusy(false);
  }
}

upload.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const files = Array.from(fileInput.files);
  fileInput.value = '';
  void load(files);
});

let dragDepth = 0;
function endDrag() {
  dragDepth = 0;
  drop.classList.remove('drag');
}
function fileDrag(e) { return e.dataTransfer?.types.includes('Files'); }
window.addEventListener('dragenter', e => {
  if (!fileDrag(e)) return;
  dragDepth++;
  if (!busy && ready) drop.classList.add('drag');
});
window.addEventListener('dragover', e => {
  if (!fileDrag(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = busy || !ready ? 'none' : 'copy';
});
window.addEventListener('dragleave', e => {
  if (fileDrag(e) && --dragDepth <= 0) endDrag();
});
window.addEventListener('drop', e => {
  endDrag();
  e.preventDefault();
  if (e.dataTransfer?.files) void load(e.dataTransfer.files);
});
window.addEventListener('dragend', endDrag);

function refreshOnReturn() {
  if (!ready || busy || document.hidden || document.querySelector('dialog[open]')) return;
  refresh().catch(error => report(messageOf(error, 'Не удалось обновить список сайтов.')));
}
document.addEventListener('visibilitychange', refreshOnReturn);
window.addEventListener('pageshow', refreshOnReturn);
window.addEventListener('focus', refreshOnReturn);
byId('retry').addEventListener('click', () => location.reload());

async function start() {
  const delay = setTimeout(() => { byId('hint').textContent = 'Подготовка хранилища…'; }, 800);
  try {
    app = await import('./app.js?build=04');
    await app.init();
    await refresh();
    ready = true;
    document.title = 'Web Tester';
    setBusy(false);
  } catch (error) {
    report(messageOf(error, 'Не удалось загрузить Web Tester. Проверьте подключение и обновите страницу.'));
    byId('retry').hidden = false;
  } finally {
    clearTimeout(delay);
    byId('hint').textContent = 'HTML или ZIP';
  }
}
void start();

// The SW is a *navigation* endpoint. It never lets an archived URL become an
// executable response on the manager's origin. Chromium deliberately detaches
// a sandboxed, opaque document from its service worker after navigation.
// Instead of asking it to fetch privileged data later, pass a stream of
// strictly data-only chunks containing a single project into the sandbox.
import { getProject, getFiles } from './storage.js';
import { startVFS } from './runner-vfs.js';
import { transformJS } from './runner-esm.js';
import { transformCSS, cssImports } from './runner-css.js';
import { checkLaunchBudget } from './runner-budget.js';

const route = new URL('./run/', import.meta.url).href;
const encoder = new TextEncoder();
const partSize = 192 * 1024;
const policy = [
  'sandbox allow-scripts allow-pointer-lock allow-orientation-lock allow-modals',
  "object-src 'none'", "frame-ancestors 'none'", "frame-src 'none'",
  "form-action 'none'", "worker-src blob: data:",
].join('; ');
const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': policy,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'private, no-store',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
export function isRunnerRequest(event) {
  return event.request.url.startsWith(route);
}
function denied(status = 404, message = 'Сайт не найден. Вернитесь в Web Tester и выберите сохранённый проект.') {
  return new Response(message, {status, headers: {...headers, 'Content-Type':'text/plain; charset=utf-8'}});
}
const jsData = obj => JSON.stringify(obj).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
function base64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let chars = '';
  for (let i = 0; i < bytes.length; i += 8192) chars += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(chars);
}
function feed(args) {
  return '<script>self[Symbol.for("wtFeed")](' + args + ');document.currentScript?.remove()</script>\n';
}
function pushChunk(bytes) {
  // Keep the 256 KiB base64 value out of the JS parser and source cache.
  // Only constant code is compiled. The inert node is released immediately.
  return '<script type="application/octet-stream">' + base64(bytes) + '</script>' +
    feed('((s)=>{s.remove();return s.textContent})(document.currentScript.previousElementSibling)');
}
async function* projectStream(info, files) {
  const sources = [startVFS, transformJS, transformCSS, cssImports].map(f => f.toString().replace(/<\/script/ig, '<\\/script'));
  yield '<!doctype html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Открытие сайта</title>' +
    '<style>body{display:grid;place-items:center;min-height:90vh;background:#0d0e10;color:white;font:16px system-ui}progress{width:100%;accent-color:white}</style></head>' +
    '<body><main>Открываем сайт…<p><progress></progress></p></main><script>(' +
      sources[0] + ')(' + jsData(info) + ',' + sources.slice(1).join(',') + ');document.currentScript?.remove()</script>\n';
  try {
    for (const [path, file] of files) {
      for (let pos = 0; pos < file.size; pos += partSize) {
        const part = new Uint8Array(await file.slice(pos, pos + partSize).arrayBuffer());
        yield pushChunk(part);
      }
      yield feed('null,' + jsData(path));
    }
    yield feed('') + '</body></html>';
  } catch {
    // Never attempt to execute a partial project.
    yield feed('false') + '</body></html>';
  }
}

export async function handleRunner(event) {
  const request = event.request;
  if (!isRunnerRequest(event) || request.method !== 'GET' || request.mode !== 'navigate' || request.destination !== 'document')
    return denied(403, 'Сайты открываются только в отдельной вкладке.');
  const url = new URL(request.url);
  const match = /^([a-f0-9]{48})\/(.*)$/.exec(url.pathname.slice(new URL(route).pathname.length));
  if (!match) return denied();
  const id = match[1];
  try {
    const project = await getProject(id);
    if (!project) return denied();
    let path;
    try {
      const segments = match[2].split('/').map(decodeURIComponent);
      if (segments.some(s => s === '.' || s === '..' || /[\0\\/]/.test(s))) return denied();
      path = segments.join('/');
    } catch { return denied(); }
    const files = await getFiles(id);
    if (!path) path = project.entry;
    if (path.endsWith('/') || !files.has(path)) {
      const dir = path ? path.replace(/\/$/, '') + '/' : '';
      path = [dir+'index.html', dir+'index.htm',path+'.html',path+'.htm'].find(x => files.has(x));
    }
    if (!path || !/\.html?$/i.test(path) || !files.has(path)) return denied();
    let bytes;
    try { bytes = checkLaunchBudget(files, path); }
    catch (error) { return denied(413, error.message); }
    const iterator = projectStream({root: route + id + '/', path, entry: project.entry, bytes}, files);
    const stream = new ReadableStream({
      async pull(control) {
        const {done, value} = await iterator.next();
        if (done) control.close();
        else control.enqueue(encoder.encode(value));
      },
      cancel() { return iterator.return(); },
    });
    return new Response(stream, {headers});
  } catch {
    return denied(500, 'Не удалось прочитать проект из памяти устройства. Попробуйте загрузить его заново.');
  }
}

// The trusted application and the untrusted runner have disjoint handlers.
// No project response ever enters the shell cache and there is no SPA catch-all.
import { assets, revision } from './shell-cache.js';
import { isRunnerRequest, handleRunner } from './runner-sw.js';

const scope = new URL(self.registration.scope);
const prefix = 'web-tester:shell:' + encodeURIComponent(scope.pathname) + ':';
const cacheName = prefix + revision;
// Cache the directory URL for the shell. Pretty-URL hosts may redirect
// /index.html to /, and a redirected response cannot serve a navigation.
const localURLs = new Map(assets.map(file => {
  const url = new URL(file, scope);
  return [url.pathname, file === 'index.html' ? scope.href : url.href];
}));
localURLs.set(scope.pathname, scope.href);

function shellRequest(url) {
  return new Request(url, {
    cache: 'reload', credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
  });
}

self.addEventListener('install', event => {
  // A failed download never displaces a working version. Let the browser use
  // its default waiting phase on update so open projects keep their runtime.
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const requests = Array.from(new Set(localURLs.values()), shellRequest);
    await cache.addAll(requests);
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter(key => key.startsWith(prefix) && key !== cacheName);
    await Promise.all(old.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function fetchShell(url) {
  let cache;
  try {
    cache = await caches.open(cacheName);
    const hit = await cache.match(url, { ignoreVary: true });
    if (hit && !hit.redirected) return hit;
  } catch { /* An evicted or disabled cache need not prevent an online load. */ }
  // Restore an evicted asset only from its *canonical* URL and trusted
  // headers. Never write caller-supplied query strings or redirects.
  const response = await fetch(shellRequest(url));
  if (cache && response.ok && !response.redirected) {
    try { await cache.put(url, response.clone()); } catch { /* A full disk is not a network error. */ }
  }
  return response;
}

self.addEventListener('fetch', event => {
  if (isRunnerRequest(event)) {
    event.respondWith(handleRunner(event));
    return;
  }
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== scope.origin) return;
  const shellURL = localURLs.get(url.pathname);
  if (shellURL) event.respondWith(fetchShell(shellURL));
});

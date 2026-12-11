// Serialized by runner-sw.js into a top-level sandboxed response. No access to
// IndexedDB, CacheStorage, or the manager is needed, even when offline. This
// is an adapter for browser APIs, not a security boundary: the browser's CSP
// sandbox and the manager worker's navigation-only endpoint provide that.
export function startVFS(info, transformJS, transformCSS, cssImports) {
  'use strict';
  const main = document.querySelector('main');
  const progress = document.querySelector('progress');
  const feed = Symbol.for('wtFeed');
  function fail(error) {
    main.textContent = 'Не удалось открыть сайт. ' + (error?.message || 'Загрузите проект заново.');
    delete self[feed];
  }
  if (self.origin !== 'null' || self !== self.top || self.opener !== null) {
    fail(new Error('Для запуска откройте сайт в отдельной защищённой вкладке через Web Tester.'));
    return;
  }
  const types = Object.assign(Object.create(null), {
    html:'text/html',htm:'text/html',css:'text/css',js:'text/javascript',mjs:'text/javascript',cjs:'text/javascript',
    json:'application/json',map:'application/json',webmanifest:'application/manifest+json',wasm:'application/wasm',
    xml:'application/xml',csv:'text/csv',txt:'text/plain',md:'text/markdown',glsl:'text/plain',vert:'text/plain',frag:'text/plain',wgsl:'text/plain',
    glb:'model/gltf-binary',gltf:'model/gltf+json',obj:'model/obj',mtl:'model/mtl',stl:'model/stl',usdz:'model/vnd.usdz+zip',
    jpg:'image/jpeg',jpeg:'image/jpeg',jfif:'image/jpeg',png:'image/png',apng:'image/apng',svg:'image/svg+xml',webp:'image/webp',
    gif:'image/gif',bmp:'image/bmp',ico:'image/x-icon',avif:'image/avif',tif:'image/tiff',tiff:'image/tiff',hdr:'image/vnd.radiance',ktx:'image/ktx',ktx2:'image/ktx2',
    woff:'font/woff',woff2:'font/woff2',ttf:'font/ttf',otf:'font/otf',eot:'application/vnd.ms-fontobject',
    mp3:'audio/mpeg',oga:'audio/ogg',ogg:'audio/ogg',opus:'audio/ogg',wav:'audio/wav',flac:'audio/flac',aac:'audio/aac',weba:'audio/webm',
    m4a:'audio/mp4',ogv:'video/ogg',mp4:'video/mp4',m4v:'video/mp4',webm:'video/webm',mov:'video/quicktime',vtt:'text/vtt',
    pdf:'application/pdf',zip:'application/zip',gz:'application/gzip',
  });
  const files = new Map();
  const urlOf = path => info.root + path.split('/').map(encodeURIComponent).join('/');
  let chunks = [], received = 0;
  progress.max = info.bytes || 1;
  self[feed] = function (data, path) {
    try {
      if (typeof data === 'string') {
        let bytes;
        if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(data);
        else {
          const s = atob(data);
          bytes = new Uint8Array(s.length);
          for (let i=0; i<s.length; i++) bytes[i] = s.charCodeAt(i);
        }
        chunks.push(new Blob([bytes]));
        progress.value = received += bytes.length;
      } else if (data === null) {
        const ext = path.slice(path.lastIndexOf('.')+1).toLowerCase();
        const type = types[ext] || 'application/octet-stream';
        const raw = new Blob(chunks, {type});
        files.set(path, {path, url: urlOf(path), raw, blobURL: null, type});
        chunks = [];
      } else if (data === false || received !== info.bytes || !files.has(info.path)) fail();
      else {
        delete self[feed];
        // Do not call document.open() while an HTML parser script is active.
        document.addEventListener('DOMContentLoaded', () => mount().catch(fail), {once:true});
      }
    } catch (error) { fail(error); }
  };
  const docURL = urlOf(info.path);
  const own = new URL(info.root);
  const rootDir = info.entry.slice(0, info.entry.lastIndexOf('/') + 1);
  let pageBase = docURL;
  // Resolve the canonical HTTPS URL first. Strip only this project's mount
  // point. Absolute /assets/ and nested ./ paths from built bundles both work.
  function lookup(value, base = pageBase) {
    let url;
    try { url = new URL(value, base); } catch { return {}; }
    if (url.origin !== own.origin || url.protocol !== own.protocol) return {external:url.href};
    const scoped = url.pathname.startsWith(own.pathname);
    const raw = url.pathname.slice(scoped ? own.pathname.length : 1);
    let path;
    try { path = raw.split('/').map(decodeURIComponent).join('/'); } catch { return {}; }
    if (!scoped && rootDir && files.has(rootDir + path)) path = rootDir + path;
    else if (!path) path = info.entry;
    else if (!files.has(path)) {
      const dir = path.replace(/\/$/,'') + '/';
      path = [dir+'index.html',dir+'index.htm',path+'.html',path+'.htm'].find(x => files.has(x)) || path;
    }
    const file = files.get(path);
    return {file, fragment:url.hash, address:(file?.url || urlOf(path)) + url.search + url.hash};
  }
  function assetURL(value, base = pageBase) {
    if (!value || /^(?:#|data:|blob:)/i.test(value)) return value;
    const {file, external, fragment} = lookup(value, base);
    if (external) return external;
    if (!file) return 'blob:null/wt-missing';
    file.blobURL ||= URL.createObjectURL(file.raw);
    return file.blobURL + fragment;
  }
  function resolveURL(specifier, base) {
    if (!/^(?:[./]|[A-Za-z][A-Za-z0-9+.-]*:)/.test(specifier)) return specifier;
    const {file, external, address} = lookup(specifier, base);
    return file?.url || external || address || specifier;
  }

  function installFetch() {
    const nativeFetch = self.fetch.bind(self);
    self.fetch = async (input, init) => {
      const value = input instanceof Request ? input.url : String(input);
      const {file, external, address} = lookup(value);
      if (external) return nativeFetch(input, init);
      const request = new Request(input, init);
      if (request.signal.aborted) throw request.signal.reason;
      const method = request.method.toUpperCase();
      const notFound = !file;
      if (!['GET','HEAD'].includes(method) || notFound) {
        return new Response(null, {status:notFound ? 404 : 405, statusText:notFound ? 'Not Found' : 'Method Not Allowed'});
      }
      let body = file.raw;
      const size = body.size;
      const headers = new Headers({'Content-Type':file.type, 'Accept-Ranges':'bytes'});
      let status = 200;
      const m = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get('range') || '');
      if (m && (m[1] || m[2])) {
        const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
        const end = m[1] && m[2] ? Math.min(Number(m[2]),size-1) : size-1;
        if (end < start || start >= size)
          return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
        headers.set('Content-Range','bytes '+start+'-'+end+'/'+size);
        body = body.slice(start,end+1,file.type);
        status = 206;
      }
      headers.set('Content-Length',String(body.size));
      const response = new Response(method === 'HEAD' ? null : body, {status, statusText:status===206 ? 'Partial Content' : 'OK', headers});
      Object.defineProperty(response,'url',{value:address.split('#')[0]});
      return response;
    };
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
      return open.call(this,method,assetURL(url),...rest);
    };
  }
  function srcset(value) {
    return String(value).replace(/(^|,)(\s*)([^\s,]+)(?=\s|,|$)/g, (all,start,gap,url) =>
      /(?:^|,)[\s]*data:/i.test(value) ? all : start+gap+assetURL(url));
  }
  function rewriteAttr(el, key, value) {
    if (!value || typeof value !== 'string') return value;
    const tag = el.localName;
    if (key === 'srcset' || key === 'imagesrcset') return srcset(value);
    if (key === 'style') return transformCSS(value,pageBase,assetURL);
    if (key === 'href' && (tag === 'a' || tag === 'area')) {
      if (/^(?:#|mailto:|tel:|data:|blob:|javascript:)/i.test(value)) return value;
      const {file,address,external} = lookup(value);
      return external || (file && (el.hasAttribute('download') || file.type !== 'text/html') ? assetURL(value) : address) || value;
    }
    if (key === 'src' || key === 'poster' || key === 'background' ||
        ((key === 'href' || key === 'xlink:href') && ['link','image','use','feImage'].includes(tag)))
      return assetURL(value);
    return value;
  }
  // Opaque Chromium contexts can run classic blob workers, but module
  // workers have neither import maps nor access to the page's blob URLs.
  // Compile *only* requested module workers, as finite data-URL trees.
  // Bound expansion explicitly so cycles or diamonds cannot balloon.
  let workerBudget = 32 * 1024 * 1024;
  function workerModule(file, pending = new Set()) {
    if (file.moduleURL) return file.moduleURL;
    if (pending.has(file) || pending.size >= 24) throw new Error('В воркере слишком сложная цепочка модулей.');
    pending.add(file);
    const tooBig = () => { throw new Error('Слишком большой модульный воркер. Соберите его в один файл.'); };
    if (file.raw.size > workerBudget) tooBig();
    let remaining = workerBudget;
    const source = transformJS(file.js,file.url,(spec,base) => {
      const href = resolveURL(spec,base);
      if (!href.startsWith(info.root)) return href;
      const dep = lookup(href).file;
      if (dep?.js === undefined) return href;
      const nested = workerModule(dep,pending);
      if ((remaining -= nested.length) < 0) tooBig();
      return nested;
    });
    pending.delete(file);
    if (source.length > workerBudget) tooBig();
    const data = new TextEncoder().encode(source);
    if ((workerBudget -= Math.ceil(data.length / 3) * 4 + 30) < 0) tooBig();
    let result;
    if (data.toBase64) result = data.toBase64();
    else {
      let raw = '';
      for (let i=0; i<data.length; i+=8192) raw += String.fromCharCode(...data.subarray(i,i+8192));
      result = btoa(raw);
    }
    file.moduleURL = 'data:text/javascript;base64,' + result;
    return file.moduleURL;
  }
  function installDynamicAssets() {
    const set = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(k,v) {
      return set.call(this,k,rewriteAttr(this,String(k).toLowerCase(),String(v)));
    };
    const attrs = [
      [HTMLImageElement,'src','srcset'],[HTMLScriptElement,'src'],[HTMLSourceElement,'src','srcset'],
      [HTMLMediaElement,'src'],[HTMLVideoElement,'poster'],[HTMLLinkElement,'href','imageSrcset'],
      [HTMLTrackElement,'src'],[HTMLInputElement,'src'],[HTMLAnchorElement,'href'],
    ];
    for (const [ctor,...props] of attrs) for (const key of props) {
      const descriptor = Object.getOwnPropertyDescriptor(ctor.prototype,key);
      if (!descriptor?.set || !descriptor.configurable) continue;
      Object.defineProperty(ctor.prototype,key,{...descriptor,set(value) {
        descriptor.set.call(this,rewriteAttr(this,key.toLowerCase(),String(value)));
      }});
    }
    // new Audio(url) and new FontFace(family, "url(...)") do not use
    // JavaScript-visible setters, so resolve these native constructor inputs.
    for (const [key,index] of [['Audio',0],['FontFace',1],['Worker',0]]) {
      if (typeof self[key] !== 'function') continue;
      const adapt = a => {
        if (a[index] != null) {
          if (key === 'FontFace') {
            if (typeof a[index] === 'string') a[index] = transformCSS(a[index],pageBase,assetURL);
          } else if (key === 'Worker' && a[1]?.type === 'module') {
            const file = lookup(a[index]).file;
            a[index] = file?.js !== undefined ? workerModule(file) : assetURL(a[index]);
          } else a[index] = assetURL(a[index]);
        }
        return a;
      };
      self[key] = new Proxy(self[key],{
        construct:(target,args,ctor)=>Reflect.construct(target,adapt(args),ctor),
        apply:(target,ctx,args)=>Reflect.apply(target,ctx,adapt(args)),
      });
    }
  }
  async function mount() {
    const source = await files.get(info.path).raw.text();
    const html = new DOMParser().parseFromString(source, 'text/html');
    const base = html.querySelector('base[href]');
    if (base) {
      const href = base.getAttribute('href');
      pageBase = href.startsWith('/') && !href.startsWith('//')
        ? new URL(href.slice(1),info.root).href : new URL(href,docURL).href;
      base.setAttribute('href', pageBase);
    }
    const imports = Object.create(null);
    const originalMaps = [];
    for (const map of html.querySelectorAll('script[type="importmap"]')) {
      try { originalMaps.push(JSON.parse(map.textContent)); } catch {}
      map.remove();
    }
    const cssStarted = new Set();
    async function prepareCSS(file) {
      if (cssStarted.has(file)) return;
      cssStarted.add(file);
      const text = await file.raw.text();
      for (const specifier of cssImports(text, transformCSS)) {
        const dependency = lookup(specifier, file.url).file;
        if (dependency?.type === 'text/css') await prepareCSS(dependency);
      }
      const rewritten = transformCSS(text,file.url,assetURL);
      file.blobURL = URL.createObjectURL(new Blob([rewritten],{type:file.type}));
    }
    for (const file of files.values()) {
      if (file.type === 'text/javascript') {
        const text = await file.raw.text();
        const rewritten = transformJS(text,file.url,resolveURL);
        file.blobURL = URL.createObjectURL(text===rewritten ? file.raw : new Blob([rewritten],{type:file.type}));
        // Module Workers are constructed synchronously. Keep source strings
        // for their lazy linker; no textures or other media are duplicated.
        file.js = text;
        imports[file.url] = file.blobURL;
      } else if (file.type === 'application/json' || file.type === 'application/wasm' || file.type === 'text/css') {
        if (file.type === 'text/css') await prepareCSS(file);
        imports[file.url] = assetURL(file.url);
      }
    }
    // Respect application aliases, including package-prefix maps such as
    // "three/addons/": "./lib/addons/". Blob URLs aren't directories.
    function aliases(map, target) {
      for (const [key,specifier] of Object.entries(map || {})) {
        if (typeof specifier !== 'string') continue;
        const keyURL = resolveURL(key,pageBase);
        const resolved = new URL(specifier,pageBase);
        if (key.endsWith('/') && specifier.endsWith('/') && resolved.origin === own.origin) {
          const prefix = resolved.href.startsWith(info.root) ? resolved.href : new URL(resolved.pathname.slice(1),info.root).href;
          for (const file of files.values()) if (file.url.startsWith(prefix))
            target[keyURL+file.url.slice(prefix.length)] = assetURL(file.url);
        } else target[keyURL] = assetURL(specifier,pageBase);
      }
    }
    for (const map of originalMaps) aliases(map.imports,imports);
    self[Symbol.for('wtImport')] = async (spec, currentURL, ...options) => {
      const resolved = resolveURL(String(spec),currentURL);
      const mapped = imports[resolved] || resolved;
      return options.length ? import(mapped,options[0]) : import(mapped);
    };
    for (const el of html.querySelectorAll('*')) {
      if (el.localName === 'link' && /(?:^|\s)(?:prefetch|modulepreload|preconnect|dns-prefetch)(?:\s|$)/i.test(el.rel)) {
        el.remove();
        continue;
      }
      for (const attr of Array.from(el.attributes)) {
        const value = rewriteAttr(el,attr.name,attr.value);
        if (value !== attr.value) attr.value=value;
      }
      if (el.localName === 'style') el.textContent = transformCSS(el.textContent,pageBase,assetURL);
      if (el.localName === 'script' && !el.hasAttribute('src') &&
          /^(?:module|(?:text|application)\/(?:java|ecma)script|)$/i.test((el.type || '').trim())) {
        el.textContent = transformJS(el.textContent,pageBase,resolveURL);
      }
    }
    if (Object.keys(imports).length) {
      const element = html.createElement('script');
      element.type='importmap';
      element.textContent=JSON.stringify({imports}).replace(/</g,'\\u003c');
      html.head.prepend(element);
    }
    const built = (html.doctype ? '<!doctype html>' : '') + html.documentElement.outerHTML;
    document.open();
    installFetch();
    installDynamicAssets();
    document.write(built);
    document.close();
  }
}

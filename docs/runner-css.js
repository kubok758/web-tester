// Serialized into the isolated top-level document. Read actual CSS URL tokens;
// strings, comments and data URIs can themselves contain text like "url(...)".
export function transformCSS(source, currentURL, assetURL) {
  const keyword = /^(?:url|image-set|-webkit-image-set)$/i;
  const n = source.length;
  const parts = [];
  let pos = 0, last = 0, expectImport = false, inImages = 0, depth = 0;
  const space = c => c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f';
  function skip(i) {
    while (i < n) {
      if (space(source[i])) { i++; continue; }
      if (!source.startsWith('/*', i)) break;
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
    }
    return i;
  }
  function consume(i, end) {
    while (i < n) {
      if (source[i] === end) break;
      i += source[i] === '\\' ? 2 : 1;
    }
    return i;
  }
  function resolve(start, end, raw) {
    const value = raw.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|(\r\n|[\r\n\f])|([\s\S]))/gi,
      (_, hex, newline, char) => {
        if (newline) return '';
        if (!hex) return char;
        const num = parseInt(hex,16);
        return !num || num > 0x10ffff || (num >= 0xd800 && num <= 0xdfff)
          ? '\ufffd' : String.fromCodePoint(num);
      });
    if (!value || /^(?:#|data:|blob:)/i.test(value)) return;
    const url = assetURL(value, currentURL, expectImport);
    if (!url || url === value) return;
    const clean = String(url).replace(/[\\"]/g, '\\$&')
      .replace(/[\x00-\x1f\x7f]/g, c => '\\' + c.charCodeAt(0).toString(16) + ' ');
    parts.push(source.slice(last, start), '"', clean, '"');
    last = end;
  }
  while (pos < n) {
    pos = skip(pos);
    if (pos >= n) break;
    const ch = source[pos];
    if (ch === '"' || ch === "'") {
      const end = consume(pos + 1, ch);
      if (end < n && (expectImport || inImages === depth && inImages !== 0)) {
        resolve(pos, end + 1, source.slice(pos + 1, end));
      }
      pos = end + 1;
    } else if (ch === '@' && source.slice(pos, pos + 7).toLowerCase() === '@import' &&
               !/[\w-]/.test(source[pos+7] || '')) {
      pos += 7;
      expectImport = true;
      continue;
    } else if (/[\w-]/.test(ch)) {
      let i = pos + 1;
      while (i < n && /[\w-]/.test(source[i])) i++;
      const name = source.slice(pos, i);
      pos = i;
      if (source[pos] === '(' && keyword.test(name)) {
        if (name.length !== 3) { inImages = ++depth; pos++; }
        else {
          const start = skip(pos + 1);
          const starts = source[start];
          const quoted = starts === '"' || starts === "'";
          const end = consume(start + (quoted ? 1 : 0), quoted ? starts : ')');
          const close = quoted ? skip(end + 1) : end;
          if (end < n && source[close] === ')') {
            resolve(start, end + (quoted ? 1 : 0),
              quoted ? source.slice(start + 1, end) : source.slice(start, end).trim());
          }
          pos = close + 1;
        }
      }
    } else {
      if (ch === '(') depth++;
      if (ch === ')' && depth > 0) { if (depth === inImages) inImages = 0; depth--; }
      pos += ch === '\\' ? 2 : 1;
    }
    expectImport = false;
  }
  if (!parts.length) return source;
  parts.push(source.slice(last));
  return parts.join('');
}

export function cssImports(source, transform = transformCSS) {
  const imports = [];
  transform(source, '', (value, _base, isImport) => {
    if (isImport) imports.push(value);
    return value;
  });
  return imports;
}

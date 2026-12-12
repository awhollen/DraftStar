// Export a book / folder / scene to .docx (Word) or .txt. No outside libraries.
import { textOf } from './util.js';

// ---------- tiny zip writer (store, no compression) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
export function zip(files) { // files: [{name, data: string|Uint8Array}]
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, 0, true); lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, 0, true); ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint16(30, 0, true); ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

// ---------- HTML -> Word XML ----------
const xmlEsc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SIZE_CLASS = { 'fs-s': 20, 'fs-l': 28, 'fs-xl': 36 }; // half-points (default body 24 = 12pt)

function runsFrom(node, fmt, out) {
  for (const ch of node.childNodes) {
    if (ch.nodeType === 3) {
      if (!ch.textContent) continue;
      let rpr = '';
      if (fmt.b) rpr += '<w:b/>';
      if (fmt.i) rpr += '<w:i/>';
      if (fmt.u) rpr += '<w:u w:val="single"/>';
      if (fmt.sz) rpr += `<w:sz w:val="${fmt.sz}"/><w:szCs w:val="${fmt.sz}"/>`;
      out.push(`<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${xmlEsc(ch.textContent)}</w:t></w:r>`);
    } else if (ch.nodeType === 1) {
      const t = ch.tagName;
      if (t === 'BR') { out.push('<w:r><w:br/></w:r>'); continue; }
      const f = { ...fmt };
      if (t === 'STRONG' || t === 'B') f.b = true;
      if (t === 'EM' || t === 'I') f.i = true;
      if (t === 'U') f.u = true;
      if (t === 'SPAN') {
        const c = [...ch.classList].find(c => SIZE_CLASS[c]);
        if (c) f.sz = SIZE_CLASS[c];
        else if (ch.style.fontSize) { const px = parseFloat(ch.style.fontSize); if (px) f.sz = Math.round(px * 0.75 * 2); }
      }
      runsFrom(ch, f, out);
    }
  }
}
function paragraphsXml(html) {
  const d = document.createElement('div');
  d.innerHTML = html || '';
  const ps = [];
  const blocks = [...d.childNodes];
  for (const b of blocks) {
    if (b.nodeType === 3 && !b.textContent.trim()) continue;
    const runs = [];
    if (b.nodeType === 3) runs.push(`<w:r><w:t xml:space="preserve">${xmlEsc(b.textContent)}</w:t></w:r>`);
    else runsFrom(b, {}, runs);
    ps.push(`<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr>${runs.join('')}</w:p>`);
  }
  return ps.join('');
}
const heading = (text, level = 1, pageBreak = false) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/>${pageBreak ? '<w:pageBreakBefore/>' : ''}</w:pPr><w:r><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`;
const sceneBreak = () => `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>* * *</w:t></w:r></w:p>`;

// items: ordered list of {kind:'heading', text, level} | {kind:'scene', html} | {kind:'break'}
export function buildDocx(title, items) {
  let body = '';
  let first = true;
  for (const it of items) {
    if (it.kind === 'heading') { body += heading(it.text, it.level, !first && it.level === 1); first = false; }
    else if (it.kind === 'break') body += sceneBreak();
    else if (it.kind === 'scene') { body += paragraphsXml(it.html); first = false; }
  }
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="480" w:lineRule="auto"/><w:ind w:firstLine="720"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:pPr><w:keepNext/><w:spacing w:before="480" w:after="240"/><w:jc w:val="center"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="200"/><w:jc w:val="center"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:jc w:val="center"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style>
</w:styles>`;
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
    { name: 'docProps/core.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEsc(title)}</dc:title></cp:coreProperties>` },
    { name: 'word/_rels/document.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'word/document.xml', data: doc },
    { name: 'word/styles.xml', data: styles },
  ];
  const blob = zip(files);
  return new Blob([blob], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

export function buildTxt(items) {
  const out = [];
  for (const it of items) {
    if (it.kind === 'heading') out.push('', it.text.toUpperCase(), '');
    else if (it.kind === 'break') out.push('', '* * *', '');
    else if (it.kind === 'scene') {
      const d = document.createElement('div');
      d.innerHTML = it.html || '';
      const paras = [...d.childNodes].map(n => (n.textContent || '').trim()).filter(Boolean);
      out.push(paras.join('\n\n'));
    }
  }
  return new Blob([out.join('\n').replace(/^\n+/, '') + '\n'], { type: 'text/plain;charset=utf-8' });
}

// Walk the binder from a starting node and produce export items.
// tree: Map parentId -> ordered children
export function exportItems(rootNode, childrenOf) {
  const items = [];
  function walk(node, depth) {
    if (node.type === 'scene') { items.push({ kind: 'scene', html: node.content }); return; }
    if (depth > 0) items.push({ kind: 'heading', text: node.title || '', level: Math.min(depth, 3) });
    let prevScene = false;
    for (const ch of childrenOf(node.id)) {
      if (ch.type === 'scene') {
        if (ch.excludeFromExport) continue;
        if (prevScene) items.push({ kind: 'break' });
        walk(ch, depth + 1); prevScene = true;
      } else { walk(ch, depth + 1); prevScene = false; }
    }
  }
  if (rootNode.type === 'scene') walk(rootNode, 0);
  else walk(rootNode, rootNode.parentId ? 1 : 0);
  return items;
}
export { textOf };

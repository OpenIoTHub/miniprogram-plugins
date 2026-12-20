// Pure-JS document generators for remote printing:
// - PDF 1.4 (multi-page text, diagnostic test page with CMYK/RGB bars & grid, JPEG-to-PDF)
// - PostScript Level 2 (text & test page)
// - Plain text (CRLF + Form Feed)
// - ESC/POS thermal receipt
// - ZPL label

'use strict';

var bytes = require('./libs/bytes/bytes.js');

var PAGE_SIZES = {
  iso_a4_210x297mm: { w: 595, h: 842, label: 'A4' },
  na_letter_8_5x11in: { w: 612, h: 792, label: 'Letter' },
  'na_letter_8.5x11in': { w: 612, h: 792, label: 'Letter' },
  na_legal_8_5x14in: { w: 612, h: 1008, label: 'Legal' },
  'na_legal_8.5x14in': { w: 612, h: 1008, label: 'Legal' },
  iso_a5_148x210mm: { w: 420, h: 595, label: 'A5' },
  na_index_4x6_4x6in: { w: 288, h: 432, label: '4x6' },
};

function pageDims(media) {
  return PAGE_SIZES[media] || PAGE_SIZES.iso_a4_210x297mm;
}

// Escape ASCII text for PDF literal string (...)
function pdfEscape(str) {
  var s = String(str || '');
  var out = '';
  for (var i = 0; i < s.length; i++) {
    var code = s.charCodeAt(i);
    if (code === 0x5c) out += '\\\\';
    else if (code === 0x28) out += '\\(';
    else if (code === 0x29) out += '\\)';
    else if (code >= 0x20 && code <= 0x7e) out += s.charAt(i);
    else if (code === 0x09) out += '    ';
    else out += '?';
  }
  return out;
}

function wrapLines(text, maxCols) {
  var rawLines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  var out = [];
  for (var i = 0; i < rawLines.length; i++) {
    var line = rawLines[i];
    if (line.length <= maxCols) {
      out.push(line);
      continue;
    }
    var pos = 0;
    while (pos < line.length) {
      out.push(line.slice(pos, pos + maxCols));
      pos += maxCols;
    }
  }
  return out;
}

/**
 * Assemble raw PDF objects (each is Uint8Array or ASCII string) into a valid PDF 1.4 Uint8Array.
 */
function assemblePdf(objects) {
  var chunks = [];
  var offsets = [0];
  var pos = 0;
  function push(part) {
    var u8 = part instanceof Uint8Array ? part : bytes.fromText(String(part));
    chunks.push(u8);
    pos += u8.length;
  }
  push('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');
  for (var i = 0; i < objects.length; i++) {
    offsets.push(pos);
    push((i + 1) + ' 0 obj\n');
    if (Array.isArray(objects[i])) {
      for (var j = 0; j < objects[i].length; j++) push(objects[i][j]);
    } else {
      push(objects[i]);
    }
    push('\nendobj\n');
  }
  var xrefPos = pos;
  push('xref\n0 ' + (objects.length + 1) + '\n');
  push('0000000000 65535 f \n');
  for (var k = 1; k < offsets.length; k++) {
    var s = String(offsets[k]);
    while (s.length < 10) s = '0' + s;
    push(s + ' 00000 n \n');
  }
  push('trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n');
  return bytes.concat(chunks);
}

/**
 * Generate a clean multi-page PDF 1.4 document from plain text.
 */
function buildTextPdf(text, opts) {
  var o = opts || {};
  var dim = pageDims(o.media);
  var margin = 48;
  var fontSize = o.fontSize || 11;
  var lineHeight = Math.round(fontSize * 1.45);
  var title = o.title ? String(o.title) : '';
  var usableW = dim.w - margin * 2;
  var maxCols = Math.max(30, Math.floor(usableW / (fontSize * 0.6)));
  var lines = wrapLines(text || ' ', maxCols);
  var linesPerPage = Math.max(10, Math.floor((dim.h - margin * 2 - (title ? 32 : 0)) / lineHeight));

  var pageStreams = [];
  for (var start = 0; start < lines.length; start += linesPerPage) {
    var slice = lines.slice(start, start + linesPerPage);
    var pageNum = Math.floor(start / linesPerPage) + 1;
    var totalPages = Math.max(1, Math.ceil(lines.length / linesPerPage));
    var ops = [];
    var y = dim.h - margin;
    if (title && pageNum === 1) {
      ops.push('BT /F2 15 Tf ' + margin + ' ' + y + ' Td (' + pdfEscape(title) + ') Tj ET');
      y -= 10;
      ops.push('0.75 w 0.8 0.82 0.86 RG ' + margin + ' ' + y + ' m ' + (dim.w - margin) + ' ' + y + ' l S 0 0 0 RG');
      y -= 20;
    }
    ops.push('BT /F1 ' + fontSize + ' Tf ' + lineHeight + ' TL ' + margin + ' ' + y + ' Td');
    for (var i = 0; i < slice.length; i++) {
      ops.push('(' + pdfEscape(slice[i]) + ') Tj T*');
    }
    ops.push('ET');
    // Footer page number
    ops.push(
      'BT /F1 9 Tf 0.45 0.48 0.55 rg ' +
      margin + ' 24 Td (' + pdfEscape('OpenIoTHub Remote Print  -  Page ' + pageNum + ' / ' + totalPages) + ') Tj ET 0 0 0 rg',
    );
    pageStreams.push(ops.join('\n'));
  }

  // Object layout:
  // 1: Catalog, 2: Pages, 3: Font F1 (Courier), 4: Font F2 (Helvetica-Bold)
  // Then for each page: (5 + i*2) Page obj, (6 + i*2) Content stream obj
  var pageRefs = [];
  var pageObjs = [];
  for (var p = 0; p < pageStreams.length; p++) {
    var pageId = 5 + p * 2;
    var contentId = 6 + p * 2;
    pageRefs.push(pageId + ' 0 R');
    var streamBytes = bytes.fromText(pageStreams[p]);
    pageObjs.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + dim.w + ' ' + dim.h + '] ' +
      '/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + contentId + ' 0 R >>',
    );
    pageObjs.push(['<< /Length ' + streamBytes.length + ' >>\nstream\n', streamBytes, '\nendstream']);
  }

  var objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + pageRefs.join(' ') + '] /Count ' + pageRefs.length + ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ].concat(pageObjs);

  return assemblePdf(objects);
}

/**
 * Generate a diagnostic printer test page PDF with alignment frame, CMYK/RGB bars,
 * grayscale ramp, and printer metadata.
 */
function buildTestPagePdf(info) {
  var meta = info || {};
  var dim = pageDims(meta.media);
  var w = dim.w;
  var h = dim.h;
  var m = 36;
  var now = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  var ops = [];

  // Outer border & corner registration marks
  ops.push('1 w 0.15 0.45 0.95 RG ' + m + ' ' + m + ' ' + (w - 2 * m) + ' ' + (h - 2 * m) + ' re S');
  ops.push('0.5 w 0.7 0.74 0.8 RG ' + (m + 8) + ' ' + (m + 8) + ' ' + (w - 2 * m - 16) + ' ' + (h - 2 * m - 16) + ' re S');

  // Header bar
  var hdrY = h - m - 64;
  ops.push('0.09 0.47 1 rg ' + (m + 14) + ' ' + hdrY + ' ' + (w - 2 * m - 28) + ' 46 re f');
  ops.push('BT /F2 18 Tf 1 1 1 rg ' + (m + 28) + ' ' + (hdrY + 17) + ' Td (OpenIoTHub Printer Test Page) Tj ET');
  ops.push('0 0 0 rg');

  // Metadata lines
  var y = hdrY - 26;
  var rows = [
    ['Printer:', meta.name || 'Network Printer'],
    ['Model:', meta.makeAndModel || meta.model || 'N/A'],
    ['Address:', (meta.host || 'N/A') + (meta.port ? ':' + meta.port : '')],
    ['Protocol:', String(meta.protocol || 'IPP').toUpperCase()],
    ['Paper:', dim.label + ' (' + w + ' x ' + h + ' pt)'],
    ['Timestamp:', now],
  ];
  for (var i = 0; i < rows.length; i++) {
    ops.push('BT /F2 11 Tf ' + (m + 24) + ' ' + y + ' Td (' + pdfEscape(rows[i][0]) + ') Tj ET');
    ops.push('BT /F1 11 Tf ' + (m + 110) + ' ' + y + ' Td (' + pdfEscape(rows[i][1]) + ') Tj ET');
    y -= 20;
  }

  // CMYK & RGB color calibration bars
  y -= 18;
  ops.push('BT /F2 12 Tf ' + (m + 24) + ' ' + y + ' Td (Color & Grayscale Calibration) Tj ET');
  y -= 36;
  var swatches = [
    { label: 'Cyan', r: 0, g: 0.68, b: 0.94 },
    { label: 'Magenta', r: 0.92, g: 0, b: 0.55 },
    { label: 'Yellow', r: 1, g: 0.85, b: 0 },
    { label: 'Black', r: 0.08, g: 0.08, b: 0.08 },
    { label: 'Red', r: 0.9, g: 0.15, b: 0.15 },
    { label: 'Green', r: 0.12, g: 0.72, b: 0.28 },
    { label: 'Blue', r: 0.12, g: 0.42, b: 0.96 },
  ];
  var barW = Math.floor((w - 2 * m - 48) / swatches.length) - 6;
  for (var s = 0; s < swatches.length; s++) {
    var sx = m + 24 + s * (barW + 6);
    var sw = swatches[s];
    ops.push(sw.r + ' ' + sw.g + ' ' + sw.b + ' rg ' + sx + ' ' + y + ' ' + barW + ' 26 re f');
    ops.push('BT /F1 8 Tf 0.2 0.2 0.2 rg ' + sx + ' ' + (y - 11) + ' Td (' + sw.label + ') Tj ET');
  }

  // Grayscale ramp (10 steps)
  y -= 48;
  var stepW = Math.floor((w - 2 * m - 48) / 10);
  for (var g = 0; g < 10; g++) {
    var shade = (g / 9).toFixed(2);
    var gx = m + 24 + g * stepW;
    ops.push(shade + ' ' + shade + ' ' + shade + ' rg ' + gx + ' ' + y + ' ' + (stepW - 2) + ' 22 re f');
  }
  ops.push('0 0 0 rg');

  // Typography / resolution check
  y -= 34;
  ops.push('BT /F2 12 Tf ' + (m + 24) + ' ' + y + ' Td (Typography & Line Check) Tj ET');
  var sizes = [14, 12, 10, 8];
  for (var t = 0; t < sizes.length; t++) {
    y -= sizes[t] + 8;
    ops.push(
      'BT /F1 ' + sizes[t] + ' Tf ' + (m + 24) + ' ' + y + ' Td (' +
      pdfEscape(sizes[t] + 'pt: The quick brown fox jumps over the lazy dog 0123456789') + ') Tj ET',
    );
  }

  // Alignment crosshair lines
  y -= 28;
  ops.push('0.5 w 0.2 0.2 0.2 RG ' + (m + 24) + ' ' + y + ' m ' + (w - m - 24) + ' ' + y + ' l S');
  ops.push('1.5 w ' + (m + 24) + ' ' + (y - 10) + ' m ' + (w - m - 24) + ' ' + (y - 10) + ' l S');
  ops.push('0.25 w ' + (m + 24) + ' ' + (y - 20) + ' m ' + (w - m - 24) + ' ' + (y - 20) + ' l S');

  // Footer
  ops.push('BT /F1 9 Tf 0.45 0.48 0.55 rg ' + (m + 24) + ' ' + (m + 18) + ' Td (Generated by OpenIoTHub Remote Printer Mini Program) Tj ET');

  var streamBytes = bytes.fromText(ops.join('\n'));
  var objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [5 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + w + ' ' + h + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents 6 0 R >>',
    ['<< /Length ' + streamBytes.length + ' >>\nstream\n', streamBytes, '\nendstream'],
  ];
  return assemblePdf(objects);
}

/**
 * Extract JPEG dimensions (width, height, components) from SOF0/SOF1/SOF2 marker.
 */
function parseJpegSize(jpeg) {
  if (!jpeg || jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    throw new Error('Not a valid JPEG image');
  }
  var off = 2;
  while (off + 4 < jpeg.length) {
    if (jpeg[off] !== 0xff) { off++; continue; }
    while (off < jpeg.length && jpeg[off] === 0xff) off++;
    if (off >= jpeg.length) break;
    var marker = jpeg[off++];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (off + 2 > jpeg.length) break;
    var segLen = (jpeg[off] << 8) | jpeg[off + 1];
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb)) {
      if (off + 7 < jpeg.length) {
        return {
          height: (jpeg[off + 3] << 8) | jpeg[off + 4],
          width: (jpeg[off + 5] << 8) | jpeg[off + 6],
          components: jpeg[off + 7],
        };
      }
    }
    off += segLen;
  }
  throw new Error('Could not find JPEG dimensions');
}

/**
 * Wrap a JPEG image into a single-page PDF 1.4 using DCTDecode (lossless, zero re-encoding).
 */
function buildJpegPdf(jpegBytes, opts) {
  var jpeg = jpegBytes instanceof Uint8Array ? jpegBytes : bytes.of(jpegBytes);
  var info = parseJpegSize(jpeg);
  var dim = pageDims(opts && opts.media);
  var margin = 24;
  var maxW = dim.w - margin * 2;
  var maxH = dim.h - margin * 2;
  var scale = Math.min(maxW / info.width, maxH / info.height);
  var drawW = Math.round(info.width * scale);
  var drawH = Math.round(info.height * scale);
  var x = Math.round((dim.w - drawW) / 2);
  var y = Math.round((dim.h - drawH) / 2);
  var colorSpace = info.components === 1 ? '/DeviceGray' : (info.components === 4 ? '/DeviceCMYK' : '/DeviceRGB');

  var drawOps = 'q ' + drawW + ' 0 0 ' + drawH + ' ' + x + ' ' + y + ' cm /Im0 Do Q\n';
  var drawBytes = bytes.fromText(drawOps);

  var objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + dim.w + ' ' + dim.h + '] ' +
      '/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>',
    [
      '<< /Type /XObject /Subtype /Image /Width ' + info.width + ' /Height ' + info.height +
      ' /ColorSpace ' + colorSpace + ' /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>\nstream\n',
      jpeg,
      '\nendstream',
    ],
    ['<< /Length ' + drawBytes.length + ' >>\nstream\n', drawBytes, '\nendstream'],
  ];
  return assemblePdf(objects);
}

/**
 * PostScript Level 2 text / test page generator (for legacy PostScript printers).
 */
function buildPostScript(text, opts) {
  var o = opts || {};
  var lines = wrapLines(text || 'OpenIoTHub PostScript Test Page', 76);
  var out = [
    '%!PS-Adobe-3.0',
    '%%Creator: OpenIoTHub Remote Printer',
    '%%Title: ' + pdfEscape(o.title || 'Print Job'),
    '%%EndComments',
    '/Courier findfont 11 scalefont setfont',
    '48 760 moveto',
  ];
  var y = 760;
  for (var i = 0; i < lines.length; i++) {
    if (y < 48) {
      out.push('showpage');
      y = 760;
    }
    out.push('48 ' + y + ' moveto (' + pdfEscape(lines[i]) + ') show');
    y -= 15;
  }
  out.push('showpage', '%%EOF\n');
  return bytes.fromText(out.join('\n'));
}

/**
 * Plain text with CRLF line endings + Form Feed (for Raw 9100 / LPD / text-capable IPP).
 */
function buildPlainText(text) {
  var normalized = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n');
  return bytes.fromText(normalized + '\r\n\x0c');
}

/**
 * ESC/POS thermal receipt payload (initialize, header, UTF-8 text, feed, partial cut).
 */
function buildEscPos(text, opts) {
  var o = opts || {};
  var chunks = [];
  chunks.push(new Uint8Array([0x1b, 0x40])); // ESC @ initialize
  if (o.title) {
    chunks.push(new Uint8Array([0x1b, 0x61, 0x01])); // center
    chunks.push(new Uint8Array([0x1b, 0x45, 0x01])); // bold on
    chunks.push(bytes.fromText(String(o.title) + '\n'));
    chunks.push(new Uint8Array([0x1b, 0x45, 0x00])); // bold off
    chunks.push(bytes.fromText('--------------------------------\n'));
    chunks.push(new Uint8Array([0x1b, 0x61, 0x00])); // left align
  }
  chunks.push(bytes.fromText(String(text || '') + '\n\n\n\n'));
  chunks.push(new Uint8Array([0x1d, 0x56, 0x42, 0x00])); // GS V B 0 partial cut
  return bytes.concat(chunks);
}

/**
 * ZPL label payload (wraps plain text into a clean ZPL II label if not already ^XA...^XZ).
 */
function buildZpl(text, opts) {
  var s = String(text || '').trim();
  if (s.indexOf('^XA') === 0) return bytes.fromText(s + '\n');
  var lines = wrapLines(s || (opts && opts.title) || 'OpenIoTHub Label', 40);
  var out = ['^XA', '^CI28'];
  var y = 30;
  for (var i = 0; i < lines.length && i < 12; i++) {
    out.push('^FO30,' + y + '^A0N,28,28^FD' + lines[i].replace(/\^|~/g, ' ') + '^FS');
    y += 36;
  }
  out.push('^XZ\n');
  return bytes.fromText(out.join('\n'));
}

module.exports = {
  PAGE_SIZES: PAGE_SIZES,
  buildTextPdf: buildTextPdf,
  buildTestPagePdf: buildTestPagePdf,
  buildJpegPdf: buildJpegPdf,
  parseJpegSize: parseJpegSize,
  buildPostScript: buildPostScript,
  buildPlainText: buildPlainText,
  buildEscPos: buildEscPos,
  buildZpl: buildZpl,
};

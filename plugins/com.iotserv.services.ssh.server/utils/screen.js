'use strict';

const PLAIN = {
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  reverse: false,
  hidden: false,
  strike: false,
  fg: null,
  bg: null,
};

const SCROLLBACK_LIMIT = 500;

// Modern high-contrast dark terminal ANSI 16-color palette (standard 0-7 + bright 8-15).
const ANSI_16 = [
  '#1e232a', // 0 black
  '#e06c75', // 1 red
  '#98c379', // 2 green
  '#e5c07b', // 3 yellow
  '#61afef', // 4 blue
  '#c678dd', // 5 magenta
  '#56b6c2', // 6 cyan
  '#dcdfe4', // 7 white
  '#5c6370', // 8 bright black
  '#ff7b86', // 9 bright red
  '#a9dc76', // 10 bright green
  '#ffd866', // 11 bright yellow
  '#78c5ff', // 12 bright blue
  '#df92f6', // 13 bright magenta
  '#70d6e3', // 14 bright cyan
  '#ffffff', // 15 bright white
];

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

function hex2(n) {
  const v = Math.max(0, Math.min(255, Math.round(Number(n) || 0)));
  return (v < 16 ? '0' : '') + v.toString(16);
}

function rgbHex(r, g, b) {
  return '#' + hex2(r) + hex2(g) + hex2(b);
}

const PALETTE_256 = (function () {
  const table = ANSI_16.slice();
  for (let i = 16; i < 232; i++) {
    const idx = i - 16;
    const r = CUBE_LEVELS[Math.floor(idx / 36)];
    const g = CUBE_LEVELS[Math.floor((idx % 36) / 6)];
    const b = CUBE_LEVELS[idx % 6];
    table.push(rgbHex(r, g, b));
  }
  for (let i = 232; i < 256; i++) {
    const gray = 8 + 10 * (i - 232);
    table.push(rgbHex(gray, gray, gray));
  }
  return table;
})();

function color256(index) {
  const n = Math.max(0, Math.min(255, Number(index) || 0));
  return PALETTE_256[n];
}

// DEC Special Graphics line drawing charset (used by raspi-config, nmtui, dialog, mc, htop).
const DEC_GRAPHICS = {
  '`': '◆',
  a: '▒',
  f: '°',
  g: '±',
  j: '┘',
  k: '┐',
  l: '┌',
  m: '└',
  n: '┼',
  o: '⎺',
  p: '⎻',
  q: '─',
  r: '⎼',
  s: '⎽',
  t: '├',
  u: '┤',
  v: '┴',
  w: '┬',
  x: '│',
  y: '≤',
  z: '≥',
  '{': 'π',
  '|': '≠',
  '}': '£',
  '~': '·',
};

function cloneAttr(attr) {
  return {
    bold: attr.bold,
    dim: attr.dim,
    italic: attr.italic,
    underline: attr.underline,
    reverse: attr.reverse,
    hidden: attr.hidden,
    strike: attr.strike,
    fg: attr.fg,
    bg: attr.bg,
  };
}

function sameAttr(a, b) {
  return (
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.reverse === b.reverse &&
    a.hidden === b.hidden &&
    a.strike === b.strike &&
    a.fg === b.fg &&
    a.bg === b.bg
  );
}

function widthOf(code) {
  if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0;
  if (code < 0x1100) return 1;
  if (
    code <= 0x115f ||
    code === 0x2329 ||
    code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

function blankLine(width, attr) {
  const style = attr || PLAIN;
  const line = new Array(width);
  for (let i = 0; i < width; i++) line[i] = { ch: ' ', w: 1, attr: style };
  line._runs = null;
  return line;
}

function blank(height, width, attr) {
  const lines = [];
  for (let y = 0; y < height; y++) lines.push(blankLine(width, attr));
  return lines;
}

function createScreen(cols, rows, hooks) {
  let width = Math.max(1, cols);
  let height = Math.max(1, rows);
  const notify = hooks || {};
  let currentAttr = PLAIN;
  let wrap = true;
  let originMode = false;
  let insertMode = false;
  let cursorVisible = true;
  let appCursor = false;
  let bracketed = false;
  let usingAlt = false;
  let regionTop = 0;
  let regionBottom = height - 1;
  const mouseModes = { 1000: false, 1002: false, 1003: false, 1006: false };
  const charsets = ['B', 'B'];
  let activeCharset = 0;
  let lastChar = null;
  const scrollback = [];
  let altSaved = null;
  let saved = null;

  const primary = { lines: blank(height, width), cx: 0, cy: 0 };
  const alt = { lines: blank(height, width), cx: 0, cy: 0 };

  function active() {
    return usingAlt ? alt : primary;
  }

  function respond(text) {
    if (text && notify.onResponse) notify.onResponse(text);
  }

  function clampCursor(buf) {
    if (buf.cx < 0) buf.cx = 0;
    if (buf.cy < 0) buf.cy = 0;
    if (buf.cx > width) buf.cx = width;
    if (buf.cy > height - 1) buf.cy = height - 1;
  }

  function breakWide(line, x) {
    const cell = line[x];
    if (!cell) return;
    if (cell.w === 0 && x > 0) {
      line[x - 1] = { ch: ' ', w: 1, attr: line[x - 1].attr };
      line[x] = { ch: ' ', w: 1, attr: cell.attr };
      line._runs = null;
    } else if (cell.w === 2 && x + 1 < line.length) {
      line[x] = { ch: ' ', w: 1, attr: cell.attr };
      line[x + 1] = { ch: ' ', w: 1, attr: line[x + 1].attr };
      line._runs = null;
    }
  }

  function fill(line, from, to, attr) {
    const style = attr || PLAIN;
    for (let x = from; x < to && x < line.length; x++) {
      breakWide(line, x);
      line[x] = { ch: ' ', w: 1, attr: style };
    }
    line._runs = null;
  }

  function scrollUp(count) {
    const buf = active();
    const n = Math.max(0, Math.min(count, regionBottom - regionTop + 1));
    for (let i = 0; i < n; i++) {
      const removed = buf.lines[regionTop];
      if (!usingAlt && regionTop === 0 && regionBottom === height - 1) {
        scrollback.push(removed);
        if (scrollback.length > SCROLLBACK_LIMIT) scrollback.shift();
      }
      for (let y = regionTop; y < regionBottom; y++) buf.lines[y] = buf.lines[y + 1];
      buf.lines[regionBottom] = blankLine(width, currentAttr);
    }
  }

  function scrollDown(count) {
    const buf = active();
    const n = Math.max(0, Math.min(count, regionBottom - regionTop + 1));
    for (let i = 0; i < n; i++) {
      for (let y = regionBottom; y > regionTop; y--) buf.lines[y] = buf.lines[y - 1];
      buf.lines[regionTop] = blankLine(width, currentAttr);
    }
  }

  function resetRegion() {
    regionTop = 0;
    regionBottom = height - 1;
  }

  function clearBuffer(buf) {
    buf.lines = blank(height, width, currentAttr);
    buf.cx = 0;
    buf.cy = 0;
  }

  function useAlt(on, saveCursor, clear) {
    if (on) {
      if (!usingAlt && saveCursor) altSaved = { cx: primary.cx, cy: primary.cy };
      usingAlt = true;
      if (clear) clearBuffer(alt);
    } else if (usingAlt) {
      usingAlt = false;
      if (altSaved) {
        primary.cx = altSaved.cx;
        primary.cy = altSaved.cy;
        altSaved = null;
      }
    }
    resetRegion();
  }

  function mouseOn() {
    return mouseModes[1000] || mouseModes[1002] || mouseModes[1003] || mouseModes[1006];
  }

  function lineText(cells) {
    let text = '';
    for (let i = 0; i < cells.length; i++) {
      if (cells[i].w !== 0) text += cells[i].ch || ' ';
    }
    return text.replace(/\s+$/, '');
  }

  function locate(row) {
    if (usingAlt) return alt.lines[row] || null;
    if (row < scrollback.length) return scrollback[row];
    return primary.lines[row - scrollback.length] || null;
  }

  function runStyle(attr, selected, cursor) {
    let fg = attr.fg || '#e8eef2';
    let bg = attr.bg || '';
    if (attr.bold && fg === ANSI_16[0]) {
      fg = ANSI_16[8];
    }
    if (attr.reverse || cursor) {
      const nextFg = bg || '#111111';
      const nextBg = attr.fg == null && !attr.reverse ? '#e8eef2' : fg;
      fg = cursor && !attr.reverse ? '#111111' : nextFg;
      bg = cursor && !attr.reverse ? '#e8eef2' : nextBg;
    }
    if (selected) {
      fg = '#ffffff';
      bg = '#2b5b84';
    }
    if (attr.hidden && !selected && !cursor) {
      fg = bg || '#0d1117';
    }
    let style = 'color:' + fg + ';';
    if (bg) style += 'background-color:' + bg + ';';
    if (attr.bold) style += 'font-weight:700;';
    if (attr.dim) style += 'opacity:0.65;';
    if (attr.italic) style += 'font-style:italic;';
    if (attr.underline && attr.strike) style += 'text-decoration:underline line-through;';
    else if (attr.underline) style += 'text-decoration:underline;';
    else if (attr.strike) style += 'text-decoration:line-through;';
    return style;
  }

  function hasVisibleCell(cell) {
    if (cell.w === 0) return false;
    if (cell.ch && cell.ch !== ' ') return true;
    const attr = cell.attr;
    return Boolean(attr.bg || attr.reverse || attr.underline || attr.strike);
  }

  function runsFor(cells, cursorX, row, range) {
    const rowSelected = Boolean(range && row >= range.start.row && row <= range.end.row);
    const cacheable = cursorX < 0 && !rowSelected;
    if (cacheable && cells._runs) return cells._runs;

    let last = -1;
    for (let x = cells.length - 1; x >= 0; x--) {
      if (hasVisibleCell(cells[x])) {
        last = x;
        break;
      }
    }
    if (rowSelected) {
      const selEnd = row === range.end.row ? Math.min(cells.length - 1, range.end.col - 1) : cells.length - 1;
      if (selEnd > last) last = selEnd;
    }
    if (cursorX > last && cursorX < cells.length) last = cursorX;
    if (last < 0) {
      const empty = [{ text: ' ', style: runStyle(PLAIN, false, false), cursor: false }];
      if (cacheable) cells._runs = empty;
      return empty;
    }
    const runs = [];
    let run = null;
    for (let x = 0; x <= last && x < cells.length; x++) {
      const cell = cells[x];
      if (cell.w === 0) continue;
      const selected = rowSelected ? covers(range, row, x) : false;
      const cursor = cursorX === x;
      if (
        run &&
        !cursor &&
        !run.cursor &&
        selected === run.selected &&
        sameAttr(run.attr, cell.attr)
      ) {
        run.text += cell.ch || ' ';
      } else {
        run = {
          text: cell.ch || ' ',
          style: runStyle(cell.attr, selected, cursor),
          cursor: cursor,
          selected: selected,
          attr: cell.attr,
        };
        runs.push(run);
      }
    }
    if (cacheable) cells._runs = runs;
    return runs;
  }

  function covers(range, row, col) {
    if (!range || range.start.row > range.end.row) return false;
    if (range.start.row === range.end.row && range.start.col >= range.end.col) return false;
    if (row < range.start.row || row > range.end.row) return false;
    if (range.start.row === range.end.row) return col >= range.start.col && col < range.end.col;
    if (row === range.start.row) return col >= range.start.col;
    if (row === range.end.row) return col < range.end.col;
    return true;
  }

  function normalizeRange(range) {
    if (!range) return null;
    const a = range.start;
    const b = range.end;
    if (a.row < b.row || (a.row === b.row && a.col <= b.col)) return { start: a, end: b };
    return { start: b, end: a };
  }

  function softReset() {
    currentAttr = PLAIN;
    wrap = true;
    originMode = false;
    insertMode = false;
    cursorVisible = true;
    appCursor = false;
    bracketed = false;
    mouseModes[1000] = false;
    mouseModes[1002] = false;
    mouseModes[1003] = false;
    mouseModes[1006] = false;
    charsets[0] = 'B';
    charsets[1] = 'B';
    activeCharset = 0;
    saved = null;
    resetRegion();
  }

  function reset() {
    softReset();
    usingAlt = false;
    altSaved = null;
    scrollback.length = 0;
    clearBuffer(primary);
    clearBuffer(alt);
  }

  return {
    put: function (ch, code) {
      let mapped = ch;
      let mappedCode = code;
      if (charsets[activeCharset] === '0' && DEC_GRAPHICS[ch]) {
        mapped = DEC_GRAPHICS[ch];
        mappedCode = mapped.charCodeAt(0);
      }
      const w = widthOf(mappedCode);
      if (!w) return;
      lastChar = { ch: mapped, code: mappedCode };
      const buf = active();
      if (buf.cx >= width || (w === 2 && buf.cx + w > width)) {
        if (wrap) {
          buf.cx = 0;
          this.lf();
        } else {
          buf.cx = Math.max(0, width - w);
        }
      }
      const line = buf.lines[buf.cy];
      if (insertMode && buf.cx + w < width) {
        for (let x = width - 1; x >= buf.cx + w; x--) line[x] = line[x - w];
      }
      breakWide(line, buf.cx);
      if (w === 2) breakWide(line, buf.cx + 1);
      line[buf.cx] = { ch: mapped, w: w, attr: currentAttr };
      if (w === 2) line[buf.cx + 1] = { ch: '', w: 0, attr: currentAttr };
      line._runs = null;
      buf.cx += w;
    },

    repeatLast: function (n) {
      if (!lastChar) return;
      const count = Math.max(0, Math.min(n, width * height));
      for (let i = 0; i < count; i++) this.put(lastChar.ch, lastChar.code);
    },

    setCharset: function (slot, kind) {
      if (slot === 0 || slot === 1) charsets[slot] = kind;
    },

    shiftOut: function (out) {
      activeCharset = out ? 1 : 0;
    },

    bell: function () {
      if (notify.onBell) notify.onBell();
    },

    cr: function () {
      active().cx = 0;
    },

    bs: function () {
      const buf = active();
      if (buf.cx > 0) buf.cx -= 1;
      if (buf.lines[buf.cy][buf.cx] && buf.lines[buf.cy][buf.cx].w === 0 && buf.cx > 0) buf.cx -= 1;
    },

    tab: function () {
      const buf = active();
      const next = Math.min(width, (Math.floor(buf.cx / 8) + 1) * 8);
      buf.cx = next;
    },

    lf: function () {
      const buf = active();
      if (buf.cy === regionBottom) {
        scrollUp(1);
        return;
      }
      if (buf.cy < height - 1) buf.cy += 1;
    },

    ri: function () {
      const buf = active();
      if (buf.cy === regionTop) {
        scrollDown(1);
        return;
      }
      if (buf.cy > 0) buf.cy -= 1;
    },

    move: function (dx, dy) {
      const buf = active();
      buf.cx += dx;
      buf.cy += dy;
      clampCursor(buf);
    },

    cup: function (row, col) {
      const buf = active();
      const top = originMode ? regionTop : 0;
      const bottom = originMode ? regionBottom : height - 1;
      buf.cy = Math.max(top, Math.min(bottom, top + row - 1));
      buf.cx = Math.max(0, Math.min(width - 1, col - 1));
    },

    col: function (column) {
      active().cx = Math.max(0, Math.min(width - 1, column - 1));
    },

    row: function (line) {
      const top = originMode ? regionTop : 0;
      const bottom = originMode ? regionBottom : height - 1;
      active().cy = Math.max(top, Math.min(bottom, top + line - 1));
    },

    eraseDisplay: function (mode) {
      const buf = active();
      if (mode === 3) {
        scrollback.length = 0;
        buf.lines = blank(height, width, currentAttr);
        return;
      }
      if (mode === 2) {
        buf.lines = blank(height, width, currentAttr);
        return;
      }
      if (mode === 1) {
        for (let y = 0; y < buf.cy; y++) buf.lines[y] = blankLine(width, currentAttr);
        fill(buf.lines[buf.cy], 0, buf.cx + 1, currentAttr);
        return;
      }
      fill(buf.lines[buf.cy], buf.cx, width, currentAttr);
      for (let y = buf.cy + 1; y < height; y++) buf.lines[y] = blankLine(width, currentAttr);
    },

    eraseLine: function (mode) {
      const buf = active();
      const line = buf.lines[buf.cy];
      if (mode === 2) fill(line, 0, width, currentAttr);
      else if (mode === 1) fill(line, 0, buf.cx + 1, currentAttr);
      else fill(line, buf.cx, width, currentAttr);
    },

    eraseChars: function (n) {
      const buf = active();
      fill(buf.lines[buf.cy], buf.cx, buf.cx + n, currentAttr);
    },

    insertChars: function (n) {
      const buf = active();
      const line = buf.lines[buf.cy];
      const count = Math.max(0, Math.min(n, width - buf.cx));
      for (let x = width - 1; x >= buf.cx + count; x--) line[x] = line[x - count];
      fill(line, buf.cx, buf.cx + count, currentAttr);
    },

    deleteChars: function (n) {
      const buf = active();
      const line = buf.lines[buf.cy];
      const count = Math.max(0, Math.min(n, width - buf.cx));
      for (let x = buf.cx; x < width - count; x++) line[x] = line[x + count];
      fill(line, width - count, width, currentAttr);
    },

    insertLines: function (n) {
      const buf = active();
      if (buf.cy < regionTop || buf.cy > regionBottom) return;
      const count = Math.max(0, Math.min(n, regionBottom - buf.cy + 1));
      for (let i = 0; i < count; i++) {
        for (let y = regionBottom; y > buf.cy; y--) buf.lines[y] = buf.lines[y - 1];
        buf.lines[buf.cy] = blankLine(width, currentAttr);
      }
    },

    deleteLines: function (n) {
      const buf = active();
      if (buf.cy < regionTop || buf.cy > regionBottom) return;
      const count = Math.max(0, Math.min(n, regionBottom - buf.cy + 1));
      for (let i = 0; i < count; i++) {
        for (let y = buf.cy; y < regionBottom; y++) buf.lines[y] = buf.lines[y + 1];
        buf.lines[regionBottom] = blankLine(width, currentAttr);
      }
    },

    scrollUp: scrollUp,
    scrollDown: scrollDown,

    setScrollRegion: function (top, bottom) {
      let nextTop = (top || 1) - 1;
      let nextBottom = (bottom || height) - 1;
      if (nextTop < 0) nextTop = 0;
      if (nextBottom > height - 1) nextBottom = height - 1;
      if (nextTop >= nextBottom) return;
      regionTop = nextTop;
      regionBottom = nextBottom;
      const buf = active();
      buf.cx = 0;
      buf.cy = originMode ? regionTop : 0;
    },

    sgr: function (params) {
      const list = params.length ? params : [0];
      let next = cloneAttr(currentAttr);
      for (let i = 0; i < list.length; i++) {
        const value = list[i];
        if (value === 0) next = cloneAttr(PLAIN);
        else if (value === 1) next.bold = true;
        else if (value === 2) next.dim = true;
        else if (value === 3) next.italic = true;
        else if (value === 4) next.underline = true;
        else if (value === 7) next.reverse = true;
        else if (value === 8) next.hidden = true;
        else if (value === 9) next.strike = true;
        else if (value === 22) {
          next.bold = false;
          next.dim = false;
        } else if (value === 23) next.italic = false;
        else if (value === 24) next.underline = false;
        else if (value === 27) next.reverse = false;
        else if (value === 28) next.hidden = false;
        else if (value === 29) next.strike = false;
        else if (value >= 30 && value <= 37) next.fg = ANSI_16[value - 30];
        else if (value === 39) next.fg = null;
        else if (value >= 40 && value <= 47) next.bg = ANSI_16[value - 40];
        else if (value === 49) next.bg = null;
        else if (value >= 90 && value <= 97) next.fg = ANSI_16[value - 90 + 8];
        else if (value >= 100 && value <= 107) next.bg = ANSI_16[value - 100 + 8];
        else if (value === 38 || value === 48) {
          const isFg = value === 38;
          const mode = list[i + 1];
          if (mode === 5 && i + 2 < list.length) {
            const c = color256(list[i + 2]);
            if (isFg) next.fg = c;
            else next.bg = c;
            i += 2;
          } else if (mode === 2 && i + 4 < list.length) {
            const c = rgbHex(list[i + 2], list[i + 3], list[i + 4]);
            if (isFg) next.fg = c;
            else next.bg = c;
            i += 4;
          }
        }
      }
      currentAttr = next;
    },

    setModes: function (priv, params, enable) {
      for (let i = 0; i < params.length; i++) {
        const code = params[i];
        if (!priv) {
          if (code === 4) insertMode = enable;
          continue;
        }
        if (code === 1) appCursor = enable;
        else if (code === 6) {
          originMode = enable;
          const buf = active();
          buf.cx = 0;
          buf.cy = originMode ? regionTop : 0;
        } else if (code === 7) wrap = enable;
        else if (code === 25) cursorVisible = enable;
        else if (code === 2004) bracketed = enable;
        else if (code === 1000 || code === 1002 || code === 1003 || code === 1006) {
          mouseModes[code] = enable;
        } else if (code === 1048) {
          if (enable) this.saveCursor();
          else this.restoreCursor();
        } else if (code === 47 || code === 1047) useAlt(enable, false, enable);
        else if (code === 1049) useAlt(enable, true, enable);
      }
    },

    saveCursor: function () {
      const buf = active();
      saved = { cx: buf.cx, cy: buf.cy, attr: currentAttr, originMode: originMode };
    },

    restoreCursor: function () {
      if (!saved) return;
      const buf = active();
      buf.cx = saved.cx;
      buf.cy = saved.cy;
      currentAttr = saved.attr;
      originMode = Boolean(saved.originMode);
      clampCursor(buf);
    },

    osc: function (body) {
      const split = body.indexOf(';');
      if (split < 0) return;
      const code = body.slice(0, split);
      if ((code === '0' || code === '2') && notify.onTitle) notify.onTitle(body.slice(split + 1));
    },

    reportStatus: function () {
      respond('\x1b[0n');
    },

    reportCursor: function (decPrivate) {
      const buf = active();
      const row = (originMode ? buf.cy - regionTop : buf.cy) + 1;
      const col = Math.min(buf.cx, width - 1) + 1;
      respond((decPrivate ? '\x1b[?' : '\x1b[') + row + ';' + col + 'R');
    },

    reportDa1: function () {
      respond('\x1b[?62;c');
    },

    reportDa2: function () {
      respond('\x1b[>0;276;0c');
    },

    reportSize: function () {
      respond('\x1b[8;' + height + ';' + width + 't');
    },

    softReset: softReset,
    reset: reset,

    clearScrollback: function () {
      scrollback.length = 0;
    },

    resize: function (nextCols, nextRows) {
      const cols = Math.max(1, nextCols);
      const rows = Math.max(1, nextRows);
      fit(primary, cols, rows);
      fit(alt, cols, rows);
      for (let i = 0; i < scrollback.length; i++) scrollback[i] = fitLine(scrollback[i], cols);
      width = cols;
      height = rows;
      resetRegion();
      clampCursor(primary);
      clampCursor(alt);
    },

    lines: function () {
      const out = [];
      if (!usingAlt) {
        for (let i = 0; i < scrollback.length; i++) out.push(lineText(scrollback[i]));
      }
      const buf = active();
      for (let y = 0; y < height; y++) out.push(lineText(buf.lines[y]));
      return out;
    },

    visibleText: function () {
      const buf = active();
      const out = [];
      for (let y = 0; y < height; y++) out.push(lineText(buf.lines[y]));
      while (out.length > 0 && out[out.length - 1] === '') out.pop();
      return out.join('\n');
    },

    lineCount: function () {
      return usingAlt ? height : scrollback.length + height;
    },

    wordAt: function (row, col) {
      const cells = locate(row);
      if (!cells) return { row: row, start: 0, end: 0 };
      let x = Math.max(0, Math.min(col, cells.length - 1));
      if (cells[x] && cells[x].w === 0 && x > 0) x -= 1;
      const word = function (cell) {
        return cell && cell.w !== 0 && cell.ch && cell.ch !== ' ' && !/\s/.test(cell.ch);
      };
      let start = x;
      let end = x;
      if (!word(cells[x])) {
        while (start > 0 && !word(cells[start - 1])) start -= 1;
        while (end < cells.length && !word(cells[end])) end += 1;
      } else {
        while (start > 0 && word(cells[start - 1])) start -= 1;
        end = start;
        while (end < cells.length && word(cells[end])) end += cells[end].w || 1;
      }
      return { row: row, start: start, end: end };
    },

    copy: function (start, end) {
      const range = normalizeRange({ start: start, end: end });
      if (!range) return '';
      const parts = [];
      for (let row = range.start.row; row <= range.end.row; row++) {
        const cells = locate(row) || [];
        let from = 0;
        let to = cells.length;
        if (row === range.start.row) from = range.start.col;
        if (row === range.end.row) to = range.end.col;
        let text = '';
        for (let x = from; x < to && x < cells.length; x++) {
          if (cells[x].w !== 0) text += cells[x].ch || ' ';
        }
        parts.push(text.replace(/\s+$/, ''));
      }
      return parts.join('\n');
    },

    pointer: function (button, down, col, row) {
      if (!mouseOn()) return '';
      const x = Math.max(1, Math.min(width, col + 1));
      const y = Math.max(1, Math.min(height, row + 1));
      if (mouseModes[1006]) {
        return '\x1b[<' + button + ';' + x + ';' + y + (down ? 'M' : 'm');
      }
      if (!down) return '';
      return '\x1b[M' + String.fromCharCode(32 + button, 32 + x, 32 + y);
    },

    snapshot: function (range, options) {
      const selected = normalizeRange(range);
      const buf = active();
      const maxHistory = options && options.maxHistory > 0 ? options.maxHistory : scrollback.length;
      const historyStart = usingAlt ? 0 : Math.max(0, scrollback.length - maxHistory);
      const history = [];
      if (!usingAlt) {
        for (let i = historyStart; i < scrollback.length; i++) {
          history.push({ runs: runsFor(scrollback[i], -1, i, selected) });
        }
      }
      const base = usingAlt ? 0 : scrollback.length;
      const view = [];
      for (let y = 0; y < height; y++) {
        let cursorX = -1;
        if (cursorVisible && y === buf.cy && buf.cx < width) {
          cursorX = buf.cx;
          if (buf.lines[y][cursorX] && buf.lines[y][cursorX].w === 0 && cursorX > 0) cursorX -= 1;
        }
        view.push({ runs: runsFor(buf.lines[y], cursorX, base + y, selected) });
      }
      return {
        history: history,
        historyOffset: historyStart,
        rows: view,
        cursor: { x: Math.max(0, Math.min(buf.cx, width)), y: buf.cy },
        cursorVisible: cursorVisible,
        alt: usingAlt,
      };
    },

    state: function () {
      return {
        alt: usingAlt,
        appCursor: appCursor,
        cursorVisible: cursorVisible,
        bracketed: bracketed,
        mouse: mouseOn(),
        mouseSgr: !!mouseModes[1006],
        cols: width,
        rows: height,
      };
    },
  };

  function fitLine(line, cols) {
    const next = blankLine(cols, PLAIN);
    const count = Math.min(cols, line.length);
    for (let x = 0; x < count; x++) next[x] = line[x];
    if (next[cols - 1] && next[cols - 1].w === 2) next[cols - 1] = { ch: ' ', w: 1, attr: PLAIN };
    if (next[0] && next[0].w === 0) next[0] = { ch: ' ', w: 1, attr: PLAIN };
    next._runs = null;
    return next;
  }

  function fit(buf, cols, rows) {
    const next = [];
    for (let y = 0; y < rows; y++) next.push(buf.lines[y] ? fitLine(buf.lines[y], cols) : blankLine(cols, PLAIN));
    buf.lines = next;
    if (buf.cx > cols) buf.cx = cols;
    if (buf.cy > rows - 1) buf.cy = rows - 1;
  }
}

module.exports = {
  createScreen: createScreen,
  widthOf: widthOf,
  color256: color256,
  ANSI_16: ANSI_16,
};

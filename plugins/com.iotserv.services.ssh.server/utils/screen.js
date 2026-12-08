'use strict';

const PLAIN = { bold: false, reverse: false, fg: null, bg: null };
const SCROLLBACK_LIMIT = 500;

const COLORS = [
  '#1c1c1c',
  '#cc4444',
  '#44aa44',
  '#cccc44',
  '#4488cc',
  '#cc44cc',
  '#44cccc',
  '#e8eef2',
];

function cloneAttr(attr) {
  return { bold: attr.bold, reverse: attr.reverse, fg: attr.fg, bg: attr.bg };
}

function sameAttr(a, b) {
  return a.bold === b.bold && a.reverse === b.reverse && a.fg === b.fg && a.bg === b.bg;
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
  let cursorVisible = true;
  let appCursor = false;
  let bracketed = false;
  let usingAlt = false;
  let regionTop = 0;
  let regionBottom = height - 1;
  const mouseModes = { 1000: false, 1002: false, 1006: false };
  const scrollback = [];
  let altSaved = null;
  let saved = null;

  const primary = { lines: blank(height, width), cx: 0, cy: 0 };
  const alt = { lines: blank(height, width), cx: 0, cy: 0 };

  function active() {
    return usingAlt ? alt : primary;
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
    } else if (cell.w === 2 && x + 1 < line.length) {
      line[x] = { ch: ' ', w: 1, attr: cell.attr };
      line[x + 1] = { ch: ' ', w: 1, attr: line[x + 1].attr };
    }
  }

  function fill(line, from, to, attr) {
    const style = attr || PLAIN;
    for (let x = from; x < to && x < line.length; x++) {
      breakWide(line, x);
      line[x] = { ch: ' ', w: 1, attr: style };
    }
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
    return mouseModes[1000] || mouseModes[1002] || mouseModes[1006];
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
    let fg = attr.fg == null ? '#e8eef2' : COLORS[attr.fg];
    let bg = attr.bg == null ? '' : COLORS[attr.bg];
    if (attr.reverse || cursor) {
      const nextFg = bg || '#111111';
      const nextBg = attr.fg == null && !attr.reverse ? '#e8eef2' : fg;
      fg = cursor && !attr.reverse ? '#111111' : nextFg;
      bg = cursor && !attr.reverse ? '#e8eef2' : nextBg;
    }
    if (selected) {
      fg = '#ffffff';
      bg = '#3d5a80';
    }
    let style = 'color:' + fg;
    if (bg) style += ';background-color:' + bg;
    if (attr.bold) style += ';font-weight:700';
    return style;
  }

  function runsFor(cells, cursorX, row, range) {
    let last = -1;
    for (let x = cells.length - 1; x >= 0; x--) {
      if (cells[x].w !== 0 && cells[x].ch && cells[x].ch !== ' ') {
        last = x;
        break;
      }
    }
    if (cursorX > last && cursorX < cells.length) last = cursorX;
    if (last < 0) return [{ text: ' ', style: runStyle(PLAIN, false, false), cursor: false }];
    const runs = [];
    let run = null;
    for (let x = 0; x <= last && x < cells.length; x++) {
      const cell = cells[x];
      if (cell.w === 0) continue;
      const selected = range ? covers(range, row, x) : false;
      const cursor = cursorX === x;
      if (
        run &&
        !cursor &&
        !run.cursor &&
        !selected &&
        !run.selected &&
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

  return {
    put: function (ch, code) {
      const w = widthOf(code);
      if (!w) return;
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
      breakWide(line, buf.cx);
      if (w === 2) breakWide(line, buf.cx + 1);
      line[buf.cx] = { ch: ch, w: w, attr: currentAttr };
      if (w === 2) line[buf.cx + 1] = { ch: '', w: 0, attr: currentAttr };
      buf.cx += w;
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
      buf.cy = Math.max(0, Math.min(height - 1, row - 1));
      buf.cx = Math.max(0, Math.min(width - 1, col - 1));
    },

    col: function (column) {
      active().cx = Math.max(0, Math.min(width - 1, column - 1));
    },

    row: function (line) {
      active().cy = Math.max(0, Math.min(height - 1, line - 1));
    },

    eraseDisplay: function (mode) {
      const buf = active();
      if (mode === 2 || mode === 3) {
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
      buf.cy = 0;
    },

    sgr: function (params) {
      const list = params.length ? params : [0];
      for (let i = 0; i < list.length; i++) {
        const value = list[i];
        if (value === 0) currentAttr = PLAIN;
        else if (value === 1) currentAttr = Object.assign(cloneAttr(currentAttr), { bold: true });
        else if (value === 22) currentAttr = Object.assign(cloneAttr(currentAttr), { bold: false });
        else if (value === 7) currentAttr = Object.assign(cloneAttr(currentAttr), { reverse: true });
        else if (value === 27) currentAttr = Object.assign(cloneAttr(currentAttr), { reverse: false });
        else if (value >= 30 && value <= 37) currentAttr = Object.assign(cloneAttr(currentAttr), { fg: value - 30 });
        else if (value === 39) currentAttr = Object.assign(cloneAttr(currentAttr), { fg: null });
        else if (value >= 40 && value <= 47) currentAttr = Object.assign(cloneAttr(currentAttr), { bg: value - 40 });
        else if (value === 49) currentAttr = Object.assign(cloneAttr(currentAttr), { bg: null });
        else if (value === 38 || value === 48) {
          const mode = list[i + 1];
          if (mode === 5) i += 2;
          else if (mode === 2) i += 4;
        }
      }
    },

    setModes: function (priv, params, enable) {
      for (let i = 0; i < params.length; i++) {
        const code = params[i];
        if (!priv) continue;
        if (code === 1) appCursor = enable;
        else if (code === 7) wrap = enable;
        else if (code === 25) cursorVisible = enable;
        else if (code === 2004) bracketed = enable;
        else if (code === 1000 || code === 1002 || code === 1006) mouseModes[code] = enable;
        else if (code === 47 || code === 1047) useAlt(enable, false, enable);
        else if (code === 1049) useAlt(enable, true, enable);
      }
    },

    saveCursor: function () {
      const buf = active();
      saved = { cx: buf.cx, cy: buf.cy, attr: currentAttr };
    },

    restoreCursor: function () {
      if (!saved) return;
      const buf = active();
      buf.cx = saved.cx;
      buf.cy = saved.cy;
      currentAttr = saved.attr;
      clampCursor(buf);
    },

    osc: function (body) {
      const split = body.indexOf(';');
      if (split < 0) return;
      const code = body.slice(0, split);
      if ((code === '0' || code === '2') && notify.onTitle) notify.onTitle(body.slice(split + 1));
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

    snapshot: function (range) {
      const selected = normalizeRange(range);
      const buf = active();
      const history = [];
      if (!usingAlt) {
        for (let i = 0; i < scrollback.length; i++) {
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
      };
    },
  };

  function fitLine(line, cols) {
    const next = blankLine(cols, PLAIN);
    const count = Math.min(cols, line.length);
    for (let x = 0; x < count; x++) next[x] = line[x];
    if (next[cols - 1] && next[cols - 1].w === 2) next[cols - 1] = { ch: ' ', w: 1, attr: PLAIN };
    if (next[0] && next[0].w === 0) next[0] = { ch: ' ', w: 1, attr: PLAIN };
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
};

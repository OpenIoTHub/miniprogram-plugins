'use strict';

/** A small VT screen: cursor movement, erase, and line wrap. Enough for a shell. */
function createTerm(cols, rows) {
  let width = cols;
  let height = rows;
  let cx = 0;
  let cy = 0;
  let scrollback = [];
  let screen = blank(height, width);

  function blank(h, w) {
    const lines = [];
    for (let y = 0; y < h; y++) lines.push(spaces(w));
    return lines;
  }

  function spaces(n) {
    let text = '';
    for (let i = 0; i < n; i++) text += ' ';
    return text;
  }

  function put(ch) {
    if (cx >= width) {
      cx = 0;
      down(true);
    }
    const line = screen[cy];
    screen[cy] = line.slice(0, cx) + ch + line.slice(cx + 1);
    cx += 1;
  }

  function down(scroll) {
    if (cy + 1 < height) {
      cy += 1;
      return;
    }
    if (!scroll) return;
    scrollback.push(screen[0].replace(/\s+$/, ''));
    if (scrollback.length > 200) scrollback.shift();
    screen = screen.slice(1);
    screen.push(spaces(width));
  }

  function eraseLine(mode) {
    const line = screen[cy];
    if (mode === 2) screen[cy] = spaces(width);
    else if (mode === 1) screen[cy] = spaces(cx) + line.slice(cx);
    else screen[cy] = line.slice(0, cx) + spaces(width - cx);
  }

  function eraseScreen(mode) {
    if (mode === 2) {
      screen = blank(height, width);
      cx = 0;
      cy = 0;
      return;
    }
    if (mode === 1) {
      for (let y = 0; y < cy; y++) screen[y] = spaces(width);
      eraseLine(1);
      return;
    }
    eraseLine(0);
    for (let y = cy + 1; y < height; y++) screen[y] = spaces(width);
  }

  function csi(params, command) {
    const n = function (index, fallback) {
      const value = params[index];
      return value === undefined || value === 0 ? fallback : value;
    };
    if (command === 'A') cy = Math.max(0, cy - n(0, 1));
    else if (command === 'B') cy = Math.min(height - 1, cy + n(0, 1));
    else if (command === 'C') cx = Math.min(width - 1, cx + n(0, 1));
    else if (command === 'D') cx = Math.max(0, cx - n(0, 1));
    else if (command === 'H' || command === 'f') {
      cy = Math.max(0, Math.min(height - 1, n(0, 1) - 1));
      cx = Math.max(0, Math.min(width - 1, n(1, 1) - 1));
    } else if (command === 'J') eraseScreen(params[0] || 0);
    else if (command === 'K') eraseLine(params[0] || 0);
    else if (command === 'G') cx = Math.max(0, Math.min(width - 1, n(0, 1) - 1));
  }

  function write(text) {
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\r') cx = 0;
      else if (ch === '\n') down(true);
      else if (ch === '\b') cx = Math.max(0, cx - 1);
      else if (ch === '\t') {
        const next = Math.min(width - 1, (Math.floor(cx / 8) + 1) * 8);
        while (cx < next) put(' ');
      } else if (ch === '\x1b' && text[i + 1] === '[') {
        i += 2;
        let number = '';
        const params = [];
        while (i < text.length) {
          const code = text[i];
          if (code >= '0' && code <= '9') number += code;
          else if (code === ';') {
            params.push(Number(number || 0));
            number = '';
          } else if (code === '?') {
            // private mode, ignore the marker
          } else {
            if (number !== '') params.push(Number(number));
            csi(params, code);
            break;
          }
          i += 1;
        }
      } else if (ch === '\x1b' && text[i + 1] === ']') {
        const end = text.indexOf('\u0007', i);
        if (end < 0) break;
        i = end;
      } else if (ch >= ' ' || ch === '\u00a0') put(ch);
      i += 1;
    }
  }

  function lines() {
    const visible = screen.map(function (line) { return line.replace(/\s+$/, ''); });
    return scrollback.concat(visible);
  }

  return {
    write: write,
    lines: lines,
    resize: function (nextCols, nextRows) {
      width = nextCols;
      height = nextRows;
      screen = blank(height, width);
      cx = 0;
      cy = 0;
    },
  };
}

module.exports = { createTerm: createTerm };

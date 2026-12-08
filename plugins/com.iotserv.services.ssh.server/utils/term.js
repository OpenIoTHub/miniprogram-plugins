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

  function snapshot() {
    const above = scrollback.slice();
    for (let y = 0; y < cy; y++) above.push(trimRight(screen[y]));
    let last = cy;
    for (let y = height - 1; y > cy; y--) {
      if (trimRight(screen[y]) !== '') {
        last = y;
        break;
      }
    }
    const below = [];
    for (let y = cy + 1; y <= last; y++) below.push(trimRight(screen[y]));
    const line = screen[cy];
    return {
      above: above,
      below: below,
      before: line.slice(0, cx),
      after: trimRight(line.slice(cx)),
    };
  }

  return {
    write: write,
    lines: lines,
    snapshot: snapshot,
    resize: function (nextCols, nextRows) {
      width = nextCols;
      height = nextRows;
      screen = blank(height, width);
      cx = 0;
      cy = 0;
    },
  };
}

function trimRight(line) {
  return line.replace(/\s+$/, '');
}

/** Drop the characters the shell has already echoed from the cursor line. */
function peelEcho(line, typed) {
  const text = String(line || '');
  const local = String(typed || '');
  if (!local) return text;
  if (text.endsWith(local)) return text.slice(0, text.length - local.length);
  const max = Math.min(text.length, local.length);
  for (let n = max; n > 0; n--) {
    if (text.endsWith(local.slice(0, n))) return text.slice(0, text.length - n);
  }
  return text;
}

function present(snapshot, typed) {
  return {
    above: snapshot.above,
    below: snapshot.below,
    prompt: peelEcho(snapshot.before + snapshot.after, typed || ''),
  };
}

/**
 * Space to keep under the terminal while the IME is open.
 * A measured keyboard (at least 80px) wins. Before the first measurement,
 * a focused field keeps `reserve` so the cursor line is not covered.
 * After a real keyboard has been seen, a later 0 means it closed.
 */
function keyboardInset(reported, focused, reserve, seen) {
  const height = Math.max(0, Math.round(Number(reported) || 0));
  if (height >= 80) return height + 48;
  if (focused && !seen) return Math.max(0, Math.round(Number(reserve) || 0));
  return 0;
}

function reserveFor(windowHeight, platform) {
  const height = Number(windowHeight) > 0 ? Number(windowHeight) : 640;
  const name = String(platform || '').toLowerCase();
  const desktop = name === 'devtools' || name === 'mac' || name === 'windows' || name === 'linux';
  const portion = desktop ? 0.34 : 0.42;
  return Math.max(160, Math.min(360, Math.round(height * portion)));
}

module.exports = {
  createTerm: createTerm,
  peelEcho: peelEcho,
  present: present,
  keyboardInset: keyboardInset,
  reserveFor: reserveFor,
};

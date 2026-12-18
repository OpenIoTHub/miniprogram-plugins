'use strict';

function pointAt(text, index) {
  const code = text.charCodeAt(index);
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) {
      return {
        ch: text.slice(index, index + 2),
        code: ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000,
        size: 2,
      };
    }
  }
  return { ch: text.charAt(index), code: code, size: 1 };
}

function parseCsiParams(raw) {
  if (!raw) return [];
  // Normalize colon subparameters (e.g. 38:2::r:g:b or 38:5:n) into flat
  // numeric params while handling the ITU T.416 optional colorspace field.
  const parts = raw.split(';');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.indexOf(':') >= 0) {
      const sub = part.split(':');
      const head = Number(sub[0]) || 0;
      if ((head === 38 || head === 48) && sub[1] === '2' && sub.length >= 6) {
        // 38:2:colorspace:r:g:b -> 38, 2, r, g, b
        out.push(head, 2, Number(sub[3]) || 0, Number(sub[4]) || 0, Number(sub[5]) || 0);
      } else if ((head === 38 || head === 48) && sub[1] === '2' && sub.length === 5) {
        // 38:2:r:g:b (5-part colon format without colorspace) -> 38, 2, r, g, b
        out.push(head, 2, Number(sub[2]) || 0, Number(sub[3]) || 0, Number(sub[4]) || 0);
      } else if ((head === 38 || head === 48) && sub[1] === '5' && sub.length >= 3) {
        // 38:5:idx -> 38, 5, idx
        out.push(head, 5, Number(sub[2]) || 0);
      } else {
        out.push(head);
      }
    } else {
      out.push(part === '' ? 0 : Number(part) || 0);
    }
  }
  return out;
}

function createParser(screen) {
  let state = 'ground';
  let prefix = '';
  let rawParams = '';
  let intermediate = '';
  let osc = '';
  let charsetSlot = 0;

  function resetCsi() {
    prefix = '';
    rawParams = '';
    intermediate = '';
    state = 'ground';
  }

  function finishCsi(command) {
    const values = parseCsiParams(rawParams);
    const pfx = prefix;
    const inter = intermediate;
    resetCsi();
    dispatch(pfx, inter, values, command);
  }

  function dispatch(pfx, inter, values, command) {
    const n = function (index, fallback) {
      const value = values[index];
      return value === undefined || value === 0 ? fallback : value;
    };

    if (inter === '!' && command === 'p') {
      if (screen.softReset) screen.softReset();
      return;
    }

    if (inter) return;

    if (pfx === '?') {
      if (command === 'h') screen.setModes(true, values.length ? values : [0], true);
      else if (command === 'l') screen.setModes(true, values.length ? values : [0], false);
      else if (command === 'J') screen.eraseDisplay(values[0] || 0);
      else if (command === 'K') screen.eraseLine(values[0] || 0);
      else if (command === 'n' && values[0] === 6 && screen.reportCursor) screen.reportCursor(true);
      return;
    }

    if (pfx === '>') {
      if (command === 'c' && screen.reportDa2) screen.reportDa2();
      return;
    }

    if (pfx) return;

    if (command === 'A') screen.move(0, -n(0, 1));
    else if (command === 'B') screen.move(0, n(0, 1));
    else if (command === 'C') screen.move(n(0, 1), 0);
    else if (command === 'D') screen.move(-n(0, 1), 0);
    else if (command === 'E') {
      screen.move(0, n(0, 1));
      screen.cr();
    } else if (command === 'F') {
      screen.move(0, -n(0, 1));
      screen.cr();
    } else if (command === 'G' || command === '`') screen.col(n(0, 1));
    else if (command === 'H' || command === 'f') screen.cup(n(0, 1), n(1, 1));
    else if (command === 'd') screen.row(n(0, 1));
    else if (command === 'a') screen.move(n(0, 1), 0);
    else if (command === 'e') screen.move(0, n(0, 1));
    else if (command === 'b') {
      if (screen.repeatLast) screen.repeatLast(n(0, 1));
    } else if (command === 'J') screen.eraseDisplay(values[0] || 0);
    else if (command === 'K') screen.eraseLine(values[0] || 0);
    else if (command === 'X') screen.eraseChars(n(0, 1));
    else if (command === 'P') screen.deleteChars(n(0, 1));
    else if (command === '@') screen.insertChars(n(0, 1));
    else if (command === 'L') screen.insertLines(n(0, 1));
    else if (command === 'M') screen.deleteLines(n(0, 1));
    else if (command === 'S') screen.scrollUp(n(0, 1));
    else if (command === 'T') screen.scrollDown(n(0, 1));
    else if (command === 'r') screen.setScrollRegion(values[0] || 1, values[1] || 0);
    else if (command === 'm') screen.sgr(values);
    else if (command === 'h') screen.setModes(false, values.length ? values : [0], true);
    else if (command === 'l') screen.setModes(false, values.length ? values : [0], false);
    else if (command === 's') screen.saveCursor();
    else if (command === 'u') screen.restoreCursor();
    else if (command === 'n') {
      const code = values[0] || 0;
      if (code === 5 && screen.reportStatus) screen.reportStatus();
      else if (code === 6 && screen.reportCursor) screen.reportCursor(false);
    } else if (command === 'c') {
      if ((values[0] || 0) === 0 && screen.reportDa1) screen.reportDa1();
    } else if (command === 't') {
      if (values[0] === 18 && screen.reportSize) screen.reportSize();
    }
  }

  function feed(text) {
    let i = 0;
    while (i < text.length) {
      if (state === 'ground') {
        const point = pointAt(text, i);
        if (point.code === 0x1b) state = 'esc';
        else if (point.code === 0x0d) screen.cr();
        else if (point.code === 0x0a || point.code === 0x0b || point.code === 0x0c) screen.lf();
        else if (point.code === 0x08) screen.bs();
        else if (point.code === 0x09) screen.tab();
        else if (point.code === 0x07) {
          if (screen.bell) screen.bell();
        } else if (point.code === 0x0e) {
          if (screen.shiftOut) screen.shiftOut(true);
        } else if (point.code === 0x0f) {
          if (screen.shiftOut) screen.shiftOut(false);
        } else if (point.code >= 0x20) screen.put(point.ch, point.code);
        i += point.size;
        continue;
      }
      const ch = text.charAt(i);
      const code = text.charCodeAt(i);
      i += 1;
      if (code === 0x18 || code === 0x1a) {
        state = 'ground';
        continue;
      }
      if (state === 'esc') {
        if (ch === '[') {
          state = 'csi';
          prefix = '';
          rawParams = '';
          intermediate = '';
        } else if (ch === ']') {
          state = 'osc';
          osc = '';
        } else if (ch === 'P' || ch === 'X' || ch === '^' || ch === '_') {
          state = 'str';
        } else if (ch === '7') {
          screen.saveCursor();
          state = 'ground';
        } else if (ch === '8') {
          screen.restoreCursor();
          state = 'ground';
        } else if (ch === 'D') {
          screen.lf();
          state = 'ground';
        } else if (ch === 'M') {
          screen.ri();
          state = 'ground';
        } else if (ch === 'E') {
          screen.cr();
          screen.lf();
          state = 'ground';
        } else if (ch === 'c') {
          if (screen.reset) screen.reset();
          state = 'ground';
        } else if (ch === '(') {
          charsetSlot = 0;
          state = 'charset';
        } else if (ch === ')') {
          charsetSlot = 1;
          state = 'charset';
        } else if (ch === '*' || ch === '+' || ch === '#') {
          charsetSlot = -1;
          state = 'charset';
        } else {
          state = 'ground';
        }
      } else if (state === 'charset') {
        if (charsetSlot >= 0 && screen.setCharset) screen.setCharset(charsetSlot, ch);
        state = 'ground';
      } else if (state === 'osc') {
        if (ch === '\u0007') {
          screen.osc(osc);
          osc = '';
          state = 'ground';
        } else if (ch === '\u001b') {
          state = 'osc-st';
        } else if (osc.length < 1024) {
          osc += ch;
        }
      } else if (state === 'osc-st') {
        if (ch === '\\') screen.osc(osc);
        osc = '';
        state = 'ground';
      } else if (state === 'str') {
        if (ch === '\u001b') state = 'str-st';
        else if (ch === '\u0007') state = 'ground';
      } else if (state === 'str-st') {
        if (ch === '\\') state = 'ground';
        else if (ch !== '\u001b') state = 'str';
      } else if (state === 'csi') {
        if (ch === '?' || ch === '>' || ch === '<' || ch === '=') {
          if (!rawParams && !prefix) prefix = ch;
        } else if ((ch >= '0' && ch <= '9') || ch === ';' || ch === ':') {
          if (rawParams.length < 128) rawParams += ch;
        } else if (code >= 0x20 && code <= 0x2f) {
          if (intermediate.length < 4) intermediate += ch;
        } else if (ch >= '@' && ch <= '~') {
          finishCsi(ch);
        } else if (code === 0x1b) {
          state = 'esc';
        } else if (code === 0x08) {
          screen.bs();
        } else if (code === 0x0d) {
          screen.cr();
        } else if (code === 0x0a || code === 0x0b || code === 0x0c) {
          screen.lf();
        }
      }
    }
  }

  return { feed: feed };
}

module.exports = { createParser: createParser };

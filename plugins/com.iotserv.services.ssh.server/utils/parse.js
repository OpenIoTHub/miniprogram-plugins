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

function createParser(screen) {
  let state = 'ground';
  let params = [];
  let number = '';
  let priv = false;
  let osc = '';

  function finishCsi(command) {
    if (number !== '') params.push(Number(number));
    const values = params.slice();
    const isPrivate = priv;
    params = [];
    number = '';
    priv = false;
    state = 'ground';
    dispatch(isPrivate, values, command);
  }

  function dispatch(isPrivate, values, command) {
    const n = function (index, fallback) {
      const value = values[index];
      return value === undefined || value === 0 ? fallback : value;
    };
    if (command === 'A') screen.move(0, -n(0, 1));
    else if (command === 'B') screen.move(0, n(0, 1));
    else if (command === 'C') screen.move(n(0, 1), 0);
    else if (command === 'D') screen.move(-n(0, 1), 0);
    else if (command === 'H' || command === 'f') screen.cup(n(0, 1), n(1, 1));
    else if (command === 'G') screen.col(n(0, 1));
    else if (command === 'd') screen.row(n(0, 1));
    else if (command === 'J') screen.eraseDisplay(values[0] || 0);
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
    else if (command === 'h') screen.setModes(isPrivate, values.length ? values : [0], true);
    else if (command === 'l') screen.setModes(isPrivate, values.length ? values : [0], false);
    else if (command === 's') screen.saveCursor();
    else if (command === 'u') screen.restoreCursor();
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
        else if (point.code >= 0x20) screen.put(point.ch, point.code);
        i += point.size;
        continue;
      }
      const ch = text.charAt(i);
      i += 1;
      if (state === 'esc') {
        if (ch === '[') {
          state = 'csi';
          params = [];
          number = '';
          priv = false;
        } else if (ch === ']') {
          state = 'osc';
          osc = '';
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
        } else if (ch === '(' || ch === ')' || ch === '*' || ch === '+') state = 'charset';
        else state = 'ground';
      } else if (state === 'charset') state = 'ground';
      else if (state === 'osc') {
        if (ch === '\u0007') {
          screen.osc(osc);
          osc = '';
          state = 'ground';
        } else if (ch === '\u001b') state = 'osc-st';
        else if (osc.length < 512) osc += ch;
      } else if (state === 'osc-st') {
        if (ch === '\\') screen.osc(osc);
        osc = '';
        state = 'ground';
      } else if (state === 'csi') {
        if (ch === '?') priv = true;
        else if (ch >= '0' && ch <= '9') number += ch;
        else if (ch === ';') {
          params.push(number === '' ? 0 : Number(number));
          number = '';
        } else if (ch >= '@' && ch <= '~') finishCsi(ch);
        else if (ch === '\u001b') state = 'esc';
      }
    }
  }

  return { feed: feed };
}

module.exports = { createParser: createParser };

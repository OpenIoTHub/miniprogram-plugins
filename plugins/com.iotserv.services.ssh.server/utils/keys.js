'use strict';

const screen = require('./screen.js');

function eachPoint(text, visit) {
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        visit(text.slice(i, i + 2), ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000);
        i += 2;
        continue;
      }
    }
    visit(text.charAt(i), code);
    i += 1;
  }
}

/** Turn committed text into terminal bytes, honoring latched Ctrl and Alt. */
function encodeText(text, mods) {
  const ctrl = !!(mods && mods.ctrl);
  const alt = !!(mods && mods.alt);
  let out = '';
  eachPoint(text || '', function (ch, code) {
    let piece = ch;
    if (ctrl && code >= 64 && code < 128) piece = String.fromCharCode(code & 31);
    if (alt) piece = '\u001b' + piece;
    out += piece;
  });
  return out;
}

function modifier(mods) {
  let code = 1;
  if (mods && mods.shift) code += 1;
  if (mods && mods.alt) code += 2;
  if (mods && mods.ctrl) code += 4;
  return code;
}

/** Named keys that a phone keyboard does not emit. */
function encodeKey(name, mods, appCursor) {
  if (name === 'enter') return '\r';
  if (name === 'backspace') return '\u007f';
  if (name === 'tab') return mods && mods.shift ? '\u001b[Z' : '\t';
  if (name === 'esc') return '\u001b';
  const arrows = { up: 'A', down: 'B', right: 'C', left: 'D' };
  if (arrows[name]) {
    const letter = arrows[name];
    const code = modifier(mods);
    if (code !== 1) return '\u001b[1;' + code + letter;
    if (appCursor) return '\u001bO' + letter;
    return '\u001b[' + letter;
  }
  if (name === 'home' || name === 'end') {
    const letter = name === 'home' ? 'H' : 'F';
    const code = modifier(mods);
    if (code !== 1) return '\u001b[1;' + code + letter;
    if (appCursor) return '\u001bO' + letter;
    return '\u001b[' + letter;
  }
  if (name === 'pgup' || name === 'pgdn') {
    const num = name === 'pgup' ? '5' : '6';
    const code = modifier(mods);
    if (code !== 1) return '\u001b[' + num + ';' + code + '~';
    return '\u001b[' + num + '~';
  }
  return '';
}

function bracketPaste(text) {
  return '\u001b[200~' + text + '\u001b[201~';
}

function columns(text) {
  let count = 0;
  eachPoint(text || '', function (_ch, code) {
    count += screen.widthOf(code) || 1;
  });
  return count;
}

module.exports = {
  encodeText: encodeText,
  encodeKey: encodeKey,
  bracketPaste: bracketPaste,
  columns: columns,
};

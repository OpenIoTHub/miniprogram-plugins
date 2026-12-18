'use strict';

const screen = require('./screen.js');

// Multi-character NBSP sentinel buffer kept in the hidden direct-input field.
// Unlike a single zero-width space (U+200B), U+00A0 is a real space-separator
// character (Unicode category Zs) that iOS/Android/macOS WebViews and IMEs never
// strip or collapse on Backspace, and keeping 16 of them lets rapid or held
// Backspace presses fire continuously even before a bridge reset completes.
const INPUT_SENTINEL_CHAR = '\u00a0';
const INPUT_SENTINEL_LEN = 16;
const INPUT_SENTINEL = INPUT_SENTINEL_CHAR.repeat(INPUT_SENTINEL_LEN);
const INPUT_SENTINEL_ALT = INPUT_SENTINEL_CHAR.repeat(INPUT_SENTINEL_LEN - 1);

const SYMBOLS = [
  '|', '/', '-', '_', '~', '`', '\\', '&', ';', ':',
  '>', '<', '$', '*', '?', '!', '@', '#', '=', '+',
  '"', "'", '(', ')', '[', ']', '{', '}', '^', '%',
];

const COMBOS = {
  ctrlC: '\u0003',
  ctrlD: '\u0004',
  ctrlZ: '\u001a',
  ctrlL: '\u000c',
  ctrlA: '\u0001',
  ctrlE: '\u0005',
  ctrlR: '\u0012',
  ctrlW: '\u0017',
  ctrlU: '\u0015',
  ctrlK: '\u000b',
  ctrlB: '\u0002',
  ctrlX: '\u0018',
  ctrlO: '\u000f',
  ctrlBackslash: '\u001c',
  ctrlBracket: '\u001d',
  ctrlSpace: '\u0000',
  altB: '\u001bb',
  altF: '\u001bf',
  altD: '\u001bd',
  shiftTab: '\u001b[Z',
};

const TILDE_KEYS = {
  insert: '2',
  del: '3',
  pgup: '5',
  pgdn: '6',
  f5: '15',
  f6: '17',
  f7: '18',
  f8: '19',
  f9: '20',
  f10: '21',
  f11: '23',
  f12: '24',
};

const FN_SS3 = {
  f1: 'P',
  f2: 'Q',
  f3: 'R',
  f4: 'S',
};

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

function codePointsOf(text) {
  const out = [];
  eachPoint(String(text || ''), function (_ch, code) {
    out.push(code);
  });
  return out;
}

function splitSentinel(raw, markerChar) {
  let leadCount = 0;
  let totalCount = 0;
  let inLead = true;
  const textPts = [];
  eachPoint(String(raw || ''), function (ch, code) {
    if (markerChar && ch === markerChar) {
      totalCount += 1;
      if (inLead) leadCount += 1;
    } else {
      inLead = false;
      textPts.push(code);
    }
  });
  return {
    leadCount: leadCount,
    totalCount: totalCount,
    misplaced: totalCount !== leadCount,
    textPts: textPts,
  };
}

/**
 * Computes backspaces and added text between two input values, handling
 * multi-character sentinel deletion (empty-field or rapid Backspace on mobile
 * and desktop keyboards), caret-at-0 typing without leaking sentinel chars,
 * and multi-character IME commits.
 */
function diffInput(previous, current, sentinel) {
  const marker = sentinel || '';
  const markerChar = marker ? marker.charAt(0) : '';
  const prev = splitSentinel(previous, markerChar);
  const curr = splitSentinel(current, markerChar);

  let common = 0;
  const limit = Math.min(prev.textPts.length, curr.textPts.length);
  while (common < limit && prev.textPts[common] === curr.textPts[common]) common += 1;

  const textBackspaces = prev.textPts.length - common;
  const sentinelBackspaces = markerChar ? Math.max(0, prev.totalCount - curr.totalCount) : 0;
  const backspaces = textBackspaces + sentinelBackspaces;

  let added = '';
  for (let i = common; i < curr.textPts.length; i++) {
    added += String.fromCodePoint(curr.textPts[i]);
  }

  const minThreshold = marker.length > 1 ? Math.min(4, marker.length - 1) : 1;
  const reset = Boolean(
    markerChar &&
      (curr.totalCount < minThreshold || curr.misplaced || curr.totalCount > INPUT_SENTINEL_LEN + 8),
  );

  return {
    backspaces: backspaces,
    added: added,
    reset: reset,
  };
}

/** Turn committed text into terminal bytes, honoring active Ctrl, Alt, and Shift. */
function encodeText(text, mods) {
  const ctrl = !!(mods && mods.ctrl);
  const alt = !!(mods && mods.alt);
  const shift = !!(mods && mods.shift);
  let out = '';
  eachPoint(text || '', function (ch, code) {
    let piece = ch;
    let c = code;
    if (shift && !ctrl && c >= 97 && c <= 122) {
      c -= 32;
      piece = String.fromCharCode(c);
    }
    if (ctrl) {
      if (c >= 64 && c < 128) piece = String.fromCharCode(c & 31);
      else if (c === 32 || c === 50) piece = '\u0000';
      else if (c === 51) piece = '\u001b';
      else if (c === 52) piece = '\u001c';
      else if (c === 53) piece = '\u001d';
      else if (c === 54) piece = '\u001e';
      else if (c === 47 || c === 45 || c === 55) piece = '\u001f';
      else if (c === 63 || c === 56) piece = '\u007f';
    }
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

/** Named keys that a phone keyboard does not emit (or emits inconsistently). */
function encodeKey(name, mods, appCursor) {
  const ctrl = !!(mods && mods.ctrl);
  const alt = !!(mods && mods.alt);
  const shift = !!(mods && mods.shift);

  if (name === 'enter') return alt ? '\u001b\r' : '\r';
  if (name === 'backspace') {
    if (ctrl) return '\u0008';
    return alt ? '\u001b\u007f' : '\u007f';
  }
  if (name === 'tab') {
    if (shift) return '\u001b[Z';
    return alt ? '\u001b\t' : '\t';
  }
  if (name === 'esc') return alt ? '\u001b\u001b' : '\u001b';
  if (name === 'space') {
    if (ctrl) return '\u0000';
    return alt ? '\u001b ' : ' ';
  }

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

  if (FN_SS3[name]) {
    const letter = FN_SS3[name];
    const code = modifier(mods);
    if (code !== 1) return '\u001b[1;' + code + letter;
    return '\u001bO' + letter;
  }

  if (TILDE_KEYS[name]) {
    const num = TILDE_KEYS[name];
    const code = modifier(mods);
    if (code !== 1) return '\u001b[' + num + ';' + code + '~';
    return '\u001b[' + num + '~';
  }

  return '';
}

function encodeCombo(name) {
  return COMBOS[name] || '';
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
  INPUT_SENTINEL: INPUT_SENTINEL,
  INPUT_SENTINEL_ALT: INPUT_SENTINEL_ALT,
  INPUT_SENTINEL_CHAR: INPUT_SENTINEL_CHAR,
  SYMBOLS: SYMBOLS,
  COMBOS: COMBOS,
  diffInput: diffInput,
  encodeText: encodeText,
  encodeKey: encodeKey,
  encodeCombo: encodeCombo,
  bracketPaste: bracketPaste,
  columns: columns,
};

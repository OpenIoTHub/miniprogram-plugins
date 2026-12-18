'use strict';

// Keyboard helpers for RDP: PC/AT set-1 scancodes (what mstsc and FreeRDP
// send), a US-layout character map used for shortcuts while a modifier is
// latched, and chords that keep latched modifiers down afterwards.

const KEY = {
  esc: { code: 0x01, extended: false },
  tab: { code: 0x0f, extended: false },
  enter: { code: 0x1c, extended: false },
  backspace: { code: 0x0e, extended: false },
  space: { code: 0x39, extended: false },
  ctrl: { code: 0x1d, extended: false },
  alt: { code: 0x38, extended: false },
  shift: { code: 0x2a, extended: false },
  win: { code: 0x5b, extended: true },
  menu: { code: 0x5d, extended: true },
  capsLock: { code: 0x3a, extended: false },
  printScreen: { code: 0x37, extended: true },
  insert: { code: 0x52, extended: true },
  del: { code: 0x53, extended: true },
  home: { code: 0x47, extended: true },
  end: { code: 0x4f, extended: true },
  pageUp: { code: 0x49, extended: true },
  pageDown: { code: 0x51, extended: true },
  up: { code: 0x48, extended: true },
  down: { code: 0x50, extended: true },
  left: { code: 0x4b, extended: true },
  right: { code: 0x4d, extended: true },
  f1: { code: 0x3b, extended: false },
  f2: { code: 0x3c, extended: false },
  f3: { code: 0x3d, extended: false },
  f4: { code: 0x3e, extended: false },
  f5: { code: 0x3f, extended: false },
  f6: { code: 0x40, extended: false },
  f7: { code: 0x41, extended: false },
  f8: { code: 0x42, extended: false },
  f9: { code: 0x43, extended: false },
  f10: { code: 0x44, extended: false },
  f11: { code: 0x57, extended: false },
  f12: { code: 0x58, extended: false },
};

const ROWS = [
  ['1234567890-=', 0x02],
  ['qwertyuiop[]', 0x10],
  ["asdfghjkl;'`", 0x1e],
  ['zxcvbnm,./', 0x2c],
];
const SHIFTED = { '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '+': '=', '{': '[', '}': ']', ':': ';', '"': "'", '~': '`', '<': ',', '>': '.', '?': '/', '|': '\\' };
const CHAR_CODES = Object.create(null);
for (let r = 0; r < ROWS.length; r++) {
  for (let i = 0; i < ROWS[r][0].length; i++) CHAR_CODES[ROWS[r][0][i]] = ROWS[r][1] + i;
}
CHAR_CODES['\\'] = 0x2b;
CHAR_CODES[' '] = 0x39;

/** Scancode of a printable US-layout character, or null. */
function charScancode(ch) {
  if (CHAR_CODES[ch] !== undefined) return { code: CHAR_CODES[ch], extended: false, shift: false };
  const lower = ch.toLowerCase();
  if (lower !== ch && CHAR_CODES[lower] !== undefined) return { code: CHAR_CODES[lower], extended: false, shift: true };
  if (SHIFTED[ch] !== undefined) return { code: CHAR_CODES[SHIFTED[ch]], extended: false, shift: true };
  return null;
}

function keyOf(name) {
  if (KEY[name]) return KEY[name];
  if (typeof name === 'string' && name.length === 1) {
    const sc = charScancode(name);
    if (sc) return { code: sc.code, extended: false };
  }
  return null;
}

/**
 * Key events of a chord: modifiers down, key down/up, modifiers up; latched
 * modifiers go back down so the toolbar state stays true.
 */
function chord(mods, keyName, latched) {
  const key = keyOf(keyName);
  if (!key) return [];
  const events = [];
  const press = (k, down) => events.push({ code: k.code, extended: k.extended, down });
  for (let i = 0; i < mods.length; i++) press(KEY[mods[i]], true);
  press(key, true);
  press(key, false);
  for (let i = mods.length - 1; i >= 0; i--) press(KEY[mods[i]], false);
  if (latched) {
    for (let i = 0; i < mods.length; i++) if (latched[mods[i]]) press(KEY[mods[i]], true);
  }
  return events;
}

const SHORTCUTS = {
  copy: [['ctrl'], 'c'],
  paste: [['ctrl'], 'v'],
  cut: [['ctrl'], 'x'],
  selectAll: [['ctrl'], 'a'],
  undo: [['ctrl'], 'z'],
  save: [['ctrl'], 's'],
  find: [['ctrl'], 'f'],
  altTab: [['alt'], 'tab'],
  altF4: [['alt'], 'f4'],
  winD: [['win'], 'd'],
  winE: [['win'], 'e'],
  winR: [['win'], 'r'],
  winL: [['win'], 'l'],
  taskManager: [['ctrl', 'shift'], 'esc'],
  cad: [['ctrl', 'alt'], 'del'],
  start: [[], 'win'],
};

function shortcut(name, latched) {
  const spec = SHORTCUTS[name];
  return spec ? chord(spec[0], spec[1], latched) : [];
}

// Leading invisible sentinel so a phone keyboard's Backspace on an empty
// field still produces an input event.
const INPUT_SENTINEL = '\u200b';

function codePoints(text) {
  const out = [];
  const value = String(text || '');
  for (let i = 0; i < value.length;) {
    const cp = value.codePointAt(i);
    out.push(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return out;
}

/** Backspaces and added text between two values of the input field. */
function diffInput(previous, current) {
  const strip = (v) => (String(v || '').indexOf(INPUT_SENTINEL) === 0 ? String(v).slice(1) : String(v || ''));
  const prevRaw = String(previous || '');
  const currRaw = String(current || '');
  if (prevRaw === INPUT_SENTINEL && currRaw === '') return { backspaces: 1, added: '', reset: true };
  const a = codePoints(strip(prevRaw));
  const b = codePoints(strip(currRaw));
  let common = 0;
  while (common < a.length && common < b.length && a[common] === b[common]) common++;
  let added = '';
  for (let i = common; i < b.length; i++) added += String.fromCodePoint(b[i]);
  return { backspaces: a.length - common, added, reset: currRaw.indexOf(INPUT_SENTINEL) !== 0 };
}

module.exports = {
  KEY,
  SHORTCUTS,
  INPUT_SENTINEL,
  charScancode,
  keyOf,
  chord,
  shortcut,
  codePoints,
  diffInput,
};

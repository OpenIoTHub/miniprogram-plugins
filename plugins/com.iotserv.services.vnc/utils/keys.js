'use strict';

// X keysyms aligned with mainstream VNC clients (noVNC, TigerVNC, RealVNC).
// Latin-1 characters are their own keysym. Control characters map to standard
// X11 keysyms. Every other character uses 0x01000000 | code point.

const KEY = {
  ctrl: 0xffe3,
  alt: 0xffe9,
  shift: 0xffe1,
  win: 0xffeb,
  tab: 0xff09,
  esc: 0xff1b,
  enter: 0xff0d,
  backspace: 0xff08,
  del: 0xffff,
  insert: 0xff63,
  space: 0x0020,
  home: 0xff50,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  pageUp: 0xff55,
  pageDown: 0xff56,
  end: 0xff57,
  f1: 0xffbe,
  f2: 0xffbf,
  f3: 0xffc0,
  f4: 0xffc1,
  f5: 0xffc2,
  f6: 0xffc3,
  f7: 0xffc4,
  f8: 0xffc5,
  f9: 0xffc6,
  f10: 0xffc7,
  f11: 0xffc8,
  f12: 0xffc9,
};

// Leading sentinel kept inside the hidden/compact input field so tapping
// Backspace on the phone keyboard still produces an input change event.
const INPUT_SENTINEL = '\u200b';

function keysymOf(text, index) {
  const code = String(text).codePointAt(index || 0);
  if (code === 0x0a || code === 0x0d) return KEY.enter;
  if (code === 0x09) return KEY.tab;
  if (code === 0x08) return KEY.backspace;
  if (code >= 0x20 && code <= 0xff) return code;
  return (0x01000000 | code) >>> 0;
}

function keysymsOf(text) {
  const value = String(text || '');
  const out = [];
  for (let i = 0; i < value.length; ) {
    const code = value.codePointAt(i);
    if (code === 0x0d && value.charCodeAt(i + 1) === 0x0a) {
      out.push(KEY.enter);
      i += 2;
      continue;
    }
    out.push(keysymOf(value, i));
    i += code > 0xffff ? 2 : 1;
  }
  return out;
}

function codePointsOf(text) {
  const value = String(text || '');
  const out = [];
  for (let i = 0; i < value.length; ) {
    const code = value.codePointAt(i);
    out.push(code);
    i += code > 0xffff ? 2 : 1;
  }
  return out;
}

/**
 * Computes backspaces and added keysyms between two input values, handling
 * leading sentinel deletion (empty-field Backspace) and IME/mid-edit commits.
 */
function diffInput(previous, current, sentinel) {
  const marker = sentinel || '';
  const prevRaw = String(previous || '');
  const currRaw = String(current || '');
  if (marker && prevRaw === marker && currRaw === '') {
    return { backspaces: 1, added: '', keysyms: [], reset: true };
  }
  const prevClean = marker && prevRaw.indexOf(marker) === 0 ? prevRaw.slice(marker.length) : prevRaw;
  const currClean = marker && currRaw.indexOf(marker) === 0 ? currRaw.slice(marker.length) : currRaw;
  const prevPts = codePointsOf(prevClean);
  const currPts = codePointsOf(currClean);
  let common = 0;
  const limit = Math.min(prevPts.length, currPts.length);
  while (common < limit && prevPts[common] === currPts[common]) common += 1;
  const backspaces = prevPts.length - common;
  let added = '';
  for (let i = common; i < currPts.length; i++) {
    added += String.fromCodePoint(currPts[i]);
  }
  return {
    backspaces: backspaces,
    added: added,
    keysyms: keysymsOf(added),
    reset: Boolean(marker && currRaw.indexOf(marker) !== 0),
  };
}

/** General key chord (e.g. ['ctrl', 'alt'], KEY.del) that preserves latched modifiers. */
function chord(mods, keySym, latched) {
  const events = [];
  for (let i = 0; i < mods.length; i++) events.push([KEY[mods[i]], true]);
  events.push([keySym, true]);
  events.push([keySym, false]);
  for (let i = mods.length - 1; i >= 0; i--) events.push([KEY[mods[i]], false]);
  if (latched) {
    for (let i = 0; i < mods.length; i++) {
      if (latched[mods[i]]) events.push([KEY[mods[i]], true]);
    }
  }
  return events;
}

/** Ctrl, Alt and Delete as one chord, then the latched modifiers go back down. */
function ctrlAltDel(latched) {
  return chord(['ctrl', 'alt'], KEY.del, latched);
}

const SHORTCUTS = {
  copy: { mods: ['ctrl'], key: 0x63 },
  paste: { mods: ['ctrl'], key: 0x76 },
  cut: { mods: ['ctrl'], key: 0x78 },
  selectAll: { mods: ['ctrl'], key: 0x61 },
  undo: { mods: ['ctrl'], key: 0x7a },
  altTab: { mods: ['alt'], key: KEY.tab },
  altF4: { mods: ['alt'], key: KEY.f4 },
  winD: { mods: ['win'], key: 0x64 },
  cad: { mods: ['ctrl', 'alt'], key: KEY.del },
};

function shortcut(name, latched) {
  const spec = SHORTCUTS[name];
  if (!spec) return [];
  return chord(spec.mods, spec.key, latched);
}

module.exports = {
  KEY: KEY,
  INPUT_SENTINEL: INPUT_SENTINEL,
  SHORTCUTS: SHORTCUTS,
  keysymOf: keysymOf,
  keysymsOf: keysymsOf,
  diffInput: diffInput,
  chord: chord,
  ctrlAltDel: ctrlAltDel,
  shortcut: shortcut,
};

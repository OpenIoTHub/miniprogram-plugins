'use strict';

// X keysyms used by the web noVNC client. Latin-1 characters are their own
// keysym. Every other character uses the Unicode keysym 0x01000000 | code point.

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
};

function keysymOf(text, index) {
  const code = String(text).codePointAt(index || 0);
  if (code >= 0x20 && code <= 0xff) return code;
  return (0x01000000 | code) >>> 0;
}

function keysymsOf(text) {
  const value = String(text || '');
  const out = [];
  for (let i = 0; i < value.length; ) {
    const code = value.codePointAt(i);
    out.push(keysymOf(value, i));
    i += code > 0xffff ? 2 : 1;
  }
  return out;
}

/** Ctrl, Alt and Delete as one chord, then the latched modifiers go back down. */
function ctrlAltDel(latched) {
  const events = [
    [KEY.ctrl, true],
    [KEY.alt, true],
    [KEY.del, true],
    [KEY.del, false],
    [KEY.alt, false],
    [KEY.ctrl, false],
  ];
  if (latched && latched.ctrl) events.push([KEY.ctrl, true]);
  if (latched && latched.alt) events.push([KEY.alt, true]);
  return events;
}

module.exports = {
  KEY: KEY,
  keysymOf: keysymOf,
  keysymsOf: keysymsOf,
  ctrlAltDel: ctrlAltDel,
};

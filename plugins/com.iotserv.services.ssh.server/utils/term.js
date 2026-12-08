'use strict';

const screenApi = require('./screen.js');
const parse = require('./parse.js');

const CELL_W = 8;
const CELL_H = 16;
const PAD_X = 40;

function createTerm(cols, rows, hooks) {
  const view = screenApi.createScreen(cols, rows, hooks);
  const parser = parse.createParser(view);
  return {
    write: function (text) {
      parser.feed(String(text || ''));
    },
    lines: function () {
      return view.lines();
    },
    snapshot: function (range) {
      return view.snapshot(range);
    },
    resize: function (nextCols, nextRows) {
      view.resize(nextCols, nextRows);
    },
    state: function () {
      return view.state();
    },
    wordAt: function (row, col) {
      return view.wordAt(row, col);
    },
    copy: function (start, end) {
      return view.copy(start, end);
    },
    pointer: function (button, down, col, row) {
      return view.pointer(button, down, col, row);
    },
    lineCount: function () {
      return view.lineCount();
    },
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
  keyboardInset: keyboardInset,
  reserveFor: reserveFor,
  CELL_W: CELL_W,
  CELL_H: CELL_H,
  PAD_X: PAD_X,
};

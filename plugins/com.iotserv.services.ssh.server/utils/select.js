'use strict';

/** Union the original word with the cell under the finger. End column is exclusive. */
function cover(word, cell) {
  const points = [
    { row: word.row, col: word.start },
    { row: word.row, col: Math.max(word.start, word.end - 1) },
    { row: cell.row, col: cell.col },
  ];
  let min = points[0];
  let max = points[0];
  for (let i = 1; i < points.length; i++) {
    const point = points[i];
    if (point.row < min.row || (point.row === min.row && point.col < min.col)) min = point;
    if (point.row > max.row || (point.row === max.row && point.col > max.col)) max = point;
  }
  return {
    start: { row: min.row, col: min.col },
    end: { row: max.row, col: max.col + 1 },
  };
}

module.exports = { cover: cover };

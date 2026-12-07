'use strict';

// HTTP calls of the Phicomm R1 controller, matching the previous device page.

function keyCommand(code) {
  const key = Number(code);
  if (!Number.isInteger(key) || key < 0 || key > 65535) throw new Error('key');
  return { path: '/input-keyevent', query: { key: String(key) } };
}

function shellCommand(cmd) {
  return { path: '/do-cmd', query: { cmd: String(cmd) } };
}

function adbCommand(cmd) {
  return { path: '/do-adb-cmd', query: { cmd: String(cmd) } };
}

function uninstallCommand(packageName) {
  return shellCommand(`/system/bin/pm uninstall ${packageName}`);
}

const MEDIA = [
  { key: 88, id: 'previous' },
  { key: 89, id: 'rewind' },
  { key: 126, id: 'play' },
  { key: 127, id: 'pause' },
  { key: 86, id: 'stop' },
  { key: 90, id: 'fastForward' },
  { key: 87, id: 'next' },
  { key: 128, id: 'close' },
  { key: 129, id: 'eject' },
  { key: 130, id: 'record' },
];

module.exports = {
  keyCommand,
  shellCommand,
  adbCommand,
  uninstallCommand,
  MEDIA,
};

// The words of the entity components, in English and Chinese, and the pick
// of a language (the same rule as oih.localize: exact tag, Chinese script,
// same language, English).

'use strict';

var WORDS = {
  on: { en: 'On', zh: '开' },
  off: { en: 'Off', zh: '关' },
  unavailable: { en: 'Unavailable', zh: '不可用' },
  unknown: { en: 'Unknown', zh: '未知' },
  other: { en: 'Other', zh: '其他' },
  empty: { en: 'No devices yet', zh: '还没有设备' },
  brightness: { en: 'Brightness', zh: '亮度' },
  colorTemp: { en: 'Color temperature', zh: '色温' },
  hue: { en: 'Hue', zh: '色相' },
  saturation: { en: 'Saturation', zh: '饱和度' },
  effect: { en: 'Effect', zh: '效果' },
  none: { en: 'None', zh: '无' },
  open: { en: 'Open', zh: '打开' },
  close: { en: 'Close', zh: '关闭' },
  stop: { en: 'Stop', zh: '停止' },
  opened: { en: 'Open', zh: '已打开' },
  closed: { en: 'Closed', zh: '已关闭' },
  opening: { en: 'Opening', zh: '正在打开' },
  closing: { en: 'Closing', zh: '正在关闭' },
  position: { en: 'Position', zh: '位置' },
  tilt: { en: 'Tilt', zh: '倾角' },
  lock: { en: 'Lock', zh: '上锁' },
  unlock: { en: 'Unlock', zh: '解锁' },
  locked: { en: 'Locked', zh: '已上锁' },
  unlocked: { en: 'Unlocked', zh: '未上锁' },
  locking: { en: 'Locking', zh: '正在上锁' },
  unlocking: { en: 'Unlocking', zh: '正在解锁' },
  jammed: { en: 'Jammed', zh: '卡住' },
  code: { en: 'Code', zh: '密码' },
  speed: { en: 'Speed', zh: '风速' },
  oscillate: { en: 'Oscillate', zh: '摆头' },
  direction: { en: 'Direction', zh: '方向' },
  forward: { en: 'Forward', zh: '正转' },
  reverse: { en: 'Reverse', zh: '反转' },
  preset: { en: 'Preset', zh: '预设' },
  mode: { en: 'Mode', zh: '模式' },
  current: { en: 'Current', zh: '当前' },
  target: { en: 'Target', zh: '目标' },
  low: { en: 'Low', zh: '下限' },
  high: { en: 'High', zh: '上限' },
  humidity: { en: 'Humidity', zh: '湿度' },
  fanMode: { en: 'Fan', zh: '风速' },
  swing: { en: 'Swing', zh: '摆风' },
  swingHorizontal: { en: 'Horizontal swing', zh: '左右摆风' },
  start: { en: 'Start', zh: '开始' },
  pause: { en: 'Pause', zh: '暂停' },
  returnHome: { en: 'Return home', zh: '回充' },
  locate: { en: 'Locate', zh: '寻找' },
  cleanSpot: { en: 'Clean spot', zh: '定点清扫' },
  fanSpeed: { en: 'Suction', zh: '吸力' },
  battery: { en: 'Battery', zh: '电量' },
  press: { en: 'Press', zh: '按下' },
  volume: { en: 'Volume', zh: '音量' },
  mute: { en: 'Mute', zh: '静音' },
  source: { en: 'Source', zh: '信号源' },
  soundMode: { en: 'Sound mode', zh: '音效' },
  shuffle: { en: 'Shuffle', zh: '随机' },
  repeat: { en: 'Repeat', zh: '循环' },
  repeatOff: { en: 'Off', zh: '不循环' },
  repeatAll: { en: 'All', zh: '全部循环' },
  repeatOne: { en: 'One', zh: '单曲循环' },
  set: { en: 'Set', zh: '设定' },

  // hvac_mode and hvac_action of climate
  heat: { en: 'Heat', zh: '制热' },
  cool: { en: 'Cool', zh: '制冷' },
  heat_cool: { en: 'Heat/Cool', zh: '制热/制冷' },
  auto: { en: 'Auto', zh: '自动' },
  dry: { en: 'Dry', zh: '除湿' },
  fan_only: { en: 'Fan only', zh: '送风' },
  heating: { en: 'Heating', zh: '制热中' },
  cooling: { en: 'Cooling', zh: '制冷中' },
  drying: { en: 'Drying', zh: '除湿中' },
  fan: { en: 'Fan', zh: '送风中' },
  idle: { en: 'Idle', zh: '空闲' },
  defrosting: { en: 'Defrosting', zh: '除霜中' },
  preheating: { en: 'Preheating', zh: '预热中' },

  // vacuum activity
  cleaning: { en: 'Cleaning', zh: '清扫中' },
  docked: { en: 'Docked', zh: '已回充' },
  paused: { en: 'Paused', zh: '已暂停' },
  returning: { en: 'Returning', zh: '回充中' },
  error: { en: 'Error', zh: '故障' },

  // media player
  playing: { en: 'Playing', zh: '播放中' },
  buffering: { en: 'Buffering', zh: '缓冲中' },
  standby: { en: 'Standby', zh: '待机' },

  // common modes of fans, presets and swing
  low_speed: { en: 'Low', zh: '低' },
  medium: { en: 'Medium', zh: '中' },
  middle: { en: 'Medium', zh: '中' },
  high_speed: { en: 'High', zh: '高' },
  eco: { en: 'Eco', zh: '节能' },
  away: { en: 'Away', zh: '离家' },
  boost: { en: 'Boost', zh: '强力' },
  comfort: { en: 'Comfort', zh: '舒适' },
  home: { en: 'Home', zh: '在家' },
  sleep: { en: 'Sleep', zh: '睡眠' },
  activity: { en: 'Activity', zh: '活动' },
  quiet: { en: 'Quiet', zh: '静音' },
  turbo: { en: 'Turbo', zh: '强劲' },
  both: { en: 'Both', zh: '上下左右' },
  vertical: { en: 'Vertical', zh: '上下' },
  horizontal: { en: 'Horizontal', zh: '左右' },
};

/** Labels of binary_sensor states by device_class: [on, off]. */
var BINARY = {
  battery: [{ en: 'Low', zh: '电量低' }, { en: 'Normal', zh: '正常' }],
  battery_charging: [{ en: 'Charging', zh: '充电中' }, { en: 'Not charging', zh: '未充电' }],
  carbon_monoxide: [{ en: 'Detected', zh: '检测到' }, { en: 'Clear', zh: '正常' }],
  cold: [{ en: 'Cold', zh: '过冷' }, { en: 'Normal', zh: '正常' }],
  connectivity: [{ en: 'Connected', zh: '已连接' }, { en: 'Disconnected', zh: '已断开' }],
  door: [{ en: 'Open', zh: '开' }, { en: 'Closed', zh: '关' }],
  garage_door: [{ en: 'Open', zh: '开' }, { en: 'Closed', zh: '关' }],
  gas: [{ en: 'Detected', zh: '检测到' }, { en: 'Clear', zh: '正常' }],
  heat: [{ en: 'Hot', zh: '过热' }, { en: 'Normal', zh: '正常' }],
  light: [{ en: 'Light detected', zh: '有光' }, { en: 'No light', zh: '无光' }],
  lock: [{ en: 'Unlocked', zh: '未上锁' }, { en: 'Locked', zh: '已上锁' }],
  moisture: [{ en: 'Wet', zh: '潮湿' }, { en: 'Dry', zh: '干燥' }],
  motion: [{ en: 'Detected', zh: '有人移动' }, { en: 'Clear', zh: '无人移动' }],
  moving: [{ en: 'Moving', zh: '移动中' }, { en: 'Not moving', zh: '静止' }],
  occupancy: [{ en: 'Detected', zh: '有人' }, { en: 'Clear', zh: '无人' }],
  opening: [{ en: 'Open', zh: '开' }, { en: 'Closed', zh: '关' }],
  plug: [{ en: 'Plugged in', zh: '已插入' }, { en: 'Unplugged', zh: '未插入' }],
  power: [{ en: 'Power detected', zh: '有电' }, { en: 'No power', zh: '无电' }],
  presence: [{ en: 'Home', zh: '在家' }, { en: 'Away', zh: '离家' }],
  problem: [{ en: 'Problem', zh: '异常' }, { en: 'OK', zh: '正常' }],
  running: [{ en: 'Running', zh: '运行中' }, { en: 'Not running', zh: '未运行' }],
  safety: [{ en: 'Unsafe', zh: '不安全' }, { en: 'Safe', zh: '安全' }],
  smoke: [{ en: 'Detected', zh: '检测到烟雾' }, { en: 'Clear', zh: '正常' }],
  sound: [{ en: 'Detected', zh: '有声音' }, { en: 'Clear', zh: '安静' }],
  tamper: [{ en: 'Tampering detected', zh: '被拆动' }, { en: 'Clear', zh: '正常' }],
  update: [{ en: 'Update available', zh: '有更新' }, { en: 'Up to date', zh: '已是最新' }],
  vibration: [{ en: 'Detected', zh: '有震动' }, { en: 'Clear', zh: '无震动' }],
  window: [{ en: 'Open', zh: '开' }, { en: 'Closed', zh: '关' }],
};

/** Picks a text: exact tag, Chinese script, same language, English, anything. */
function pick(texts, locale) {
  if (texts === null || texts === undefined) return '';
  if (typeof texts !== 'object') return String(texts);
  var tags = {};
  var keys = Object.keys(texts);
  for (var i = 0; i < keys.length; i++) tags[keys[i].toLowerCase()] = texts[keys[i]];
  var tag = String(locale || 'en').replace(/_/g, '-').toLowerCase();
  if (tags[tag] !== undefined) return tags[tag];
  var parts = tag.split('-');
  var language = parts[0] || 'en';
  if (language === 'zh') {
    var traditional = false;
    for (var p = 1; p < parts.length; p++) {
      if (/^(hant|tw|hk|mo)$/.test(parts[p])) traditional = true;
    }
    var order = traditional ? ['zh-hant', 'zh-tw', 'zh-hk', 'zh-mo', 'zh'] : ['zh', 'zh-hans', 'zh-cn'];
    for (var k = 0; k < order.length; k++) {
      if (tags[order[k]] !== undefined) return tags[order[k]];
    }
  }
  if (tags[language] !== undefined) return tags[language];
  for (var j = 0; j < keys.length; j++) {
    if (keys[j].toLowerCase().split('-')[0] === language) return texts[keys[j]];
  }
  if (tags.en !== undefined) return tags.en;
  return keys.length > 0 ? texts[keys[0]] : '';
}

/** A word of the table above in `locale`; `fallback` (or the key) when there is none. */
function word(key, locale, fallback) {
  var texts = WORDS[key];
  return texts ? pick(texts, locale) : fallback === undefined ? key : fallback;
}

/** A device-defined mode (fan_mode, preset_mode, …) for display: a known word, or the value with "_" as spaces. */
function mode(value, locale) {
  if (value === null || value === undefined) return '';
  var key = String(value).toLowerCase();
  if (key === 'low' || key === 'high') key += '_speed';
  if (WORDS[key]) return pick(WORDS[key], locale);
  var text = String(value).replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The label of a binary_sensor state for its device class. */
function binary(deviceClass, on, locale) {
  var pair = BINARY[deviceClass];
  if (!pair) return word(on ? 'on' : 'off', locale);
  return pick(pair[on ? 0 : 1], locale);
}

module.exports = {
  WORDS: WORDS,
  BINARY: BINARY,
  pick: pick,
  word: word,
  mode: mode,
  binary: binary,
};

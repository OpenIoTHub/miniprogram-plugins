'use strict';

const texts = {
  title: { en: 'ESPCAM', zh: 'ESPCAM 摄像头', 'zh-Hant': 'ESPCAM 攝影機' },
  loading: { en: 'Connecting to camera…', zh: '正在连接摄像头…', 'zh-Hant': '正在連線攝影機…' },
  unreachable: {
    en: 'Cannot reach the ESPCAM service.',
    zh: '无法连接 ESPCAM 摄像头服务。',
    'zh-Hant': '無法連線到 ESPCAM 攝影機服務。',
  },
  live: { en: 'Live', zh: '实时预览', 'zh-Hant': '即時預覽' },
  pause: { en: 'Pause', zh: '暂停', 'zh-Hant': '暫停' },
  resume: { en: 'Resume', zh: '继续预览', 'zh-Hant': '繼續預覽' },
  snapshot: { en: 'Snapshot', zh: '抓拍', 'zh-Hant': '擷取' },
  savePhoto: { en: 'Save', zh: '保存到相册', 'zh-Hant': '儲存至相簿' },
  saved: { en: 'Saved to album', zh: '已保存到相册', 'zh-Hant': '已儲存至相簿' },
  saveUnsupported: {
    en: 'Saving to album is not supported in this container.',
    zh: '当前容器不支持直接保存到相册。',
    'zh-Hant': '目前容器不支援直接儲存至相簿。',
  },
  noFrame: { en: 'Waiting for frame…', zh: '等待画面…', 'zh-Hant': '等待畫面…' },
  refreshRate: { en: 'Refresh rate', zh: '刷新间隔', 'zh-Hant': '重新整理間隔' },

  // LED Flash
  ledTitle: { en: 'Flash LED', zh: '补光灯', 'zh-Hant': '補光燈' },
  ledOn: { en: 'Turn on', zh: '打开', 'zh-Hant': '開啟' },
  ledOff: { en: 'Turn off', zh: '关闭', 'zh-Hant': '關閉' },

  // Controls
  controlsTitle: { en: 'Camera settings', zh: '画面与传感器设置', 'zh-Hant': '畫面與感測器設定' },
  resolution: { en: 'Resolution', zh: '分辨率', 'zh-Hant': '解析度' },
  quality: { en: 'JPEG quality (4 = best, 63 = smallest)', zh: 'JPEG 压缩率（4 最高画质，63 最小体积）', 'zh-Hant': 'JPEG 壓縮率（4 最高畫質，63 最小體積）' },
  brightness: { en: 'Brightness', zh: '亮度', 'zh-Hant': '亮度' },
  contrast: { en: 'Contrast', zh: '对比度', 'zh-Hant': '對比度' },
  saturation: { en: 'Saturation', zh: '饱和度', 'zh-Hant': '飽和度' },
  effect: { en: 'Special effect', zh: '色彩特效', 'zh-Hant': '色彩特效' },
  wbMode: { en: 'White balance', zh: '白平衡模式', 'zh-Hant': '白平衡模式' },
  hmirror: { en: 'Horizontal mirror', zh: '水平镜像', 'zh-Hant': '水平鏡像' },
  vflip: { en: 'Vertical flip', zh: '垂直翻转', 'zh-Hant': '垂直翻轉' },
  awb: { en: 'Auto white balance (AWB)', zh: '自动白平衡 (AWB)', 'zh-Hant': '自動白平衡 (AWB)' },
  aec: { en: 'Auto exposure (AEC)', zh: '自动曝光 (AEC)', 'zh-Hant': '自動曝光 (AEC)' },
  agc: { en: 'Auto gain (AGC)', zh: '自动增益 (AGC)', 'zh-Hant': '自動增益 (AGC)' },
  lenc: { en: 'Lens correction', zh: '镜头校正', 'zh-Hant': '鏡頭校正' },
  colorbar: { en: 'Color bar test pattern', zh: '彩条测试画面', 'zh-Hant': '彩條測試畫面' },
};

module.exports = { texts };

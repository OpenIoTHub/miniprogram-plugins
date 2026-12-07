'use strict';

// Strings the page shows. oih.localize picks the app's language.

const texts = {
  urlHint: { en: 'http, https, ftp, sftp or magnet', zh: 'http、https、ftp、sftp 或 magnet' },
  add: { en: 'Add', zh: '添加' },
  secret: { en: 'RPC secret (optional)', zh: 'RPC 密钥（可选）' },
  active: { en: 'Active', zh: '进行中' },
  waiting: { en: 'Waiting', zh: '等待' },
  stopped: { en: 'Stopped', zh: '已结束' },
  empty: { en: 'No downloads', zh: '没有下载任务' },
  pause: { en: 'Pause', zh: '暂停' },
  resume: { en: 'Resume', zh: '继续' },
  remove: { en: 'Remove', zh: '删除' },
  removeTitle: { en: 'Remove this download?', zh: '删除这个任务？' },
  badUrl: {
    en: 'Use an http, https, ftp or sftp URL, or a magnet link.',
    zh: '请填写 http、https、ftp、sftp 链接，或 magnet。',
  },
  unreachable: { en: 'The service did not answer.', zh: '服务没有应答。' },
  speeds: { en: 'Down {down}  Up {up}', zh: '下载 {down}  上传 {up}' },
};

module.exports = { texts: texts };

'use strict';

const texts = {
  title: { en: 'Mini NAS', zh: '迷你 NAS', 'zh-Hant': '迷你 NAS' },
  loading: { en: 'Loading…', zh: '加载中…', 'zh-Hant': '載入中…' },
  unreachable: {
    en: 'Cannot reach the Mini NAS service.',
    zh: '无法连接迷你 NAS 服务。',
    'zh-Hant': '無法連線到迷你 NAS 服務。',
  },
  refresh: { en: 'Refresh', zh: '刷新', 'zh-Hant': '重新整理' },
  remount: { en: 'Remount', zh: '重新挂载', 'zh-Hant': '重新掛載' },
  mounted: { en: 'Mounted', zh: '已挂载', 'zh-Hant': '已掛載' },
  waitingUsb: { en: 'Waiting for USB drive…', zh: '等待插入 U 盘…', 'zh-Hant': '等待插入隨身碟…' },
  notMounted: { en: 'Storage not mounted', zh: '存储未挂载', 'zh-Hant': '儲存裝置未掛載' },
  readOnly: { en: 'Read-only', zh: '只读', 'zh-Hant': '唯讀' },
  freeSpace: { en: 'Free', zh: '可用', 'zh-Hant': '可用' },

  // Navigation & Actions
  upDir: { en: 'Up', zh: '上级', 'zh-Hant': '上一層' },
  newFolder: { en: 'New folder', zh: '新建文件夹', 'zh-Hant': '新增資料夾' },
  newNote: { en: 'New text', zh: '新建文本', 'zh-Hant': '新增文字檔' },
  upload: { en: 'Upload', zh: '上传文件', 'zh-Hant': '上傳檔案' },
  uploading: { en: 'Uploading…', zh: '正在上传…', 'zh-Hant': '正在上傳…' },
  uploaded: { en: 'Uploaded', zh: '上传成功', 'zh-Hant': '上傳成功' },
  uploadUnsupported: {
    en: 'File picker is not supported in this container.',
    zh: '当前容器不支持选择本地文件。',
    'zh-Hant': '目前容器不支援選擇本機檔案。',
  },
  emptyDir: { en: 'This folder is empty.', zh: '当前目录为空。', 'zh-Hant': '目前目錄為空。' },

  // Item actions
  preview: { en: 'Preview', zh: '预览', 'zh-Hant': '預覽' },
  copyUrl: { en: 'Copy link', zh: '复制下载链接', 'zh-Hant': '複製下載連結' },
  copied: { en: 'Copied', zh: '已复制', 'zh-Hant': '已複製' },
  rename: { en: 'Rename', zh: '重命名', 'zh-Hant': '重新命名' },
  del: { en: 'Delete', zh: '删除', 'zh-Hant': '刪除' },
  close: { en: 'Close', zh: '关闭', 'zh-Hant': '關閉' },
  save: { en: 'Save', zh: '保存', 'zh-Hant': '儲存' },
  cancel: { en: 'Cancel', zh: '取消', 'zh-Hant': '取消' },
  copyText: { en: 'Copy text', zh: '复制内容', 'zh-Hant': '複製內容' },
  saveAlbum: { en: 'Save to album', zh: '保存到相册', 'zh-Hant': '儲存至相簿' },
  savedAlbum: { en: 'Saved to album', zh: '已保存到相册', 'zh-Hant': '已儲存至相簿' },
  tooLargePreview: {
    en: 'File is too large for inline preview (> 512 KB). Copy the download link instead.',
    zh: '文件超过 512 KB，暂不支持直接预览，请复制下载链接访问。',
    'zh-Hant': '檔案超過 512 KB，暫不支援直接預覽，請複製下載連結存取。',
  },

  // Forms
  folderNamePh: { en: 'Folder name', zh: '输入文件夹名称', 'zh-Hant': '輸入資料夾名稱' },
  fileNamePh: { en: 'File name (e.g. note.txt)', zh: '文件名（如 note.txt）', 'zh-Hant': '檔案名稱（如 note.txt）' },
  fileContentPh: { en: 'Text content…', zh: '输入文本内容…', 'zh-Hant': '輸入文字內容…' },
  newNamePh: { en: 'New name', zh: '输入新名称', 'zh-Hant': '輸入新名稱' },
  invalidName: { en: 'Invalid file or folder name.', zh: '名称不合法（不能包含 / 或 \\）。', 'zh-Hant': '名稱不合法（不可包含 / 或 \\）。' },
  confirmDelTitle: { en: 'Delete', zh: '确认删除', 'zh-Hant': '確認刪除' },
  confirmDel: { en: 'Delete this item permanently?', zh: '确定永久删除该项目吗？', 'zh-Hant': '確定永久刪除此項目嗎？' },

  // Badges
  kindDir: { en: 'DIR', zh: '目录', 'zh-Hant': '目錄' },
  kindImage: { en: 'IMG', zh: '图片', 'zh-Hant': '圖片' },
  kindText: { en: 'TXT', zh: '文本', 'zh-Hant': '文字' },
  kindAudio: { en: 'AUD', zh: '音频', 'zh-Hant': '音訊' },
  kindVideo: { en: 'VID', zh: '视频', 'zh-Hant': '影片' },
  kindArchive: { en: 'ZIP', zh: '压缩', 'zh-Hant': '壓縮' },
  kindFile: { en: 'FILE', zh: '文件', 'zh-Hant': '檔案' },
};

module.exports = { texts };

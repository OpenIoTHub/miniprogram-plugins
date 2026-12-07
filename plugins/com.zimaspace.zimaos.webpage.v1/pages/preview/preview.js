Page({
  data: { kind: 'image', src: '', title: '' },
  onLoad(query) {
    const src = decodeURIComponent(query.src || '');
    const title = decodeURIComponent(query.title || '');
    this.setData({ kind: query.kind === 'video' ? 'video' : 'image', src: src, title: title });
    if (title) wx.setNavigationBarTitle({ title: title });
  },
});

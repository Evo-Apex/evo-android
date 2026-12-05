// Android 全局主题。数据请求由 Android 的 runtime.js 转发给 HTTPS 接口。
var theme = require("./utils/theme.js");

App({
  onLaunch: function () {
    // 「外观」选了跟随系统时，手机切换深浅色要跟着换（2026-11-08）。
    // 当前页面直接刷新；后面压着的页面回到前台时 onShow 自己会对一遍
    if (wx.onThemeChange) {
      wx.onThemeChange(function (res) {
        if (!theme.onSystemChange(res && res.theme)) return;
        var pages = getCurrentPages();
        var page = pages[pages.length - 1];
        if (page && page.data && page.data.theme !== undefined) page.setData({ theme: theme.getTheme() });
      });
    }
  },

  globalData: {}
});

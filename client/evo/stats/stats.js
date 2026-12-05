/**
 * 首页「我的数据」点开的那一块（2026-11-15，同 Evo 窗口数据页点卡片打开的完整表格）：
 * ?part=radar（六维图 + 数字表）/ mates（上分队友）/ combos（传奇组合）/ weapons（最常用武器）。
 * 范围在页面顶上切：本赛季（默认，同首页卡片）/ 近 30 局 / 全部。数据来自云函数 evo_mp.mystats（带 part 时回那一块的全部行）。
 */
var i18n = require("../../utils/i18n.js");
var theme = require("../../utils/theme.js");
var view = require("../utils/view.js");
var draw = require("../utils/draw.js");
var evoCloud = require("../utils/cloud.js");
var state = require("../utils/state.js");

var PARTS = ["radar", "mates", "combos", "weapons"];
var NAV_KEYS = { radar: "mineRadar", mates: "mineMates", combos: "mineCombos", weapons: "mineWeapons" };

Page({
  data: {
    lang: i18n.getLang(),
    T: i18n.T(i18n.getLang()),
    theme: theme.getTheme(),
    part: "radar",
    range: "season",        // season / 30 / all
    state: "loading",       // loading / error / unbound / ready
    error: "",
    v: null
  },

  onLoad: function (options) {
    var part = options && PARTS.indexOf(options.part) >= 0 ? options.part : "radar";
    this.setData({ part: part });
    this.load();
  },

  onShow: function () {
    var l = i18n.getLang();
    if (l !== this.data.lang) {
      this.setData({ lang: l, T: i18n.T(l) });
      this.rebuild();
    }
    var th = theme.getTheme();
    if (th !== this.data.theme) {
      this.setData({ theme: th });
      this.drawAll();
    }
    i18n.applyChrome(this.data.lang, NAV_KEYS[this.data.part]);
    theme.applyChrome(this.data.theme);
  },

  onPullDownRefresh: function () {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load: function () {
    var self = this;
    if (!this._raw) this.setData({ state: "loading" });
    return evoCloud.callEvo("mystats", { account: state.account, range: this.data.range, part: this.data.part }).then(function (r) {
      if (!r.ok) {
        if (self._raw) wx.showToast({ title: view.errText(r.code, self.data.T), icon: "none" });
        else self.setData({ state: "error", error: view.errText(r.code, self.data.T) });
        return;
      }
      self._raw = r.data;
      self.rebuild();
    });
  },

  /** 换语言时用手上的数据重拼 */
  rebuild: function () {
    if (!this._raw) return;
    var v = view.mineDetail(this._raw, this.data.T);
    var self = this;
    this.setData({ v: v, state: v.state, error: "" }, function () { self.drawAll(); });
  },

  drawAll: function () {
    var v = this.data.v;
    if (!v) return;
    var c = view.chartColors(this.data.theme);
    if (v.radar) {
      draw.withCanvas(this, "#mine-radar-big", function (ctx, w, h) { draw.radar(ctx, w, h, v.radar.chart, c, 13); });
    }
    var self = this;
    (v.part === "mates" ? v.rows : []).forEach(function (m, i) {
      if (m.spark) draw.withCanvas(self, "#mine-spark-" + i, function (ctx, w, h) { draw.spark(ctx, w, h, m.spark, c); });
    });
  },

  onRange: function (e) {
    var range = e.currentTarget.dataset.range;
    if (range === this.data.range) return;
    this.setData({ range: range });
    this.load();
  },

  onBind: function () {
    wx.switchTab({ url: "/pages/me/me" });
  }
});

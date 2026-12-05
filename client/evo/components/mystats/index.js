/**
 * 首页「我的数据」（2026-11-15，August 要的：同 Evo 窗口的数据页）：六维图、上分队友、传奇组合、最常用武器，
 * 两列卡片，每张先列前 3 行，点开进 evo/stats 看完整的那一块。放在首页「现在玩什么」和广告位下面、「大家在玩什么」上面（用户 11-15 定的）。
 *
 * 在分包 evo 里、由主包的首页异步引用（同 evo-home）。没绑定、没对局、取不到数据时整块不显示；
 * 哪张卡片这个赛季没有数据，那张就不出（不编数据）。
 * 六维图的外圈和平均线来自 Evo 统计服务器的全体玩家汇总：云函数存着一份，旧了（base_stale）就在后台调一次
 * radar_base 取新的，取好了只重拼这块（同 Evo 窗口"页面打开后在后台下载，好了只换掉这张卡片"）。
 */
var i18n = require("../../../utils/i18n.js");
var view = require("../../utils/view.js");
var draw = require("../../utils/draw.js");
var evoCloud = require("../../utils/cloud.js");
var state = require("../../utils/state.js");

var STALE_MS = 60 * 1000;          // 切回首页时，超过 1 分钟就重新读（同 evo-home）
var BASE_RETRY_MS = 10 * 60 * 1000; // 全体玩家的数据没取到：10 分钟内不再试（云函数那边也是）

Component({
  options: { styleIsolation: "apply-shared" },   // 用 app.wxss 的令牌和首页的 .hsec / .hcard / .hbar / .hpressed
  properties: {
    lang: { type: String, value: "zh" },
    theme: { type: String, value: "dark" }
  },
  data: {
    T: i18n.T("zh"),
    v: null
  },
  observers: {
    lang: function (lang) {
      this.setData({ T: i18n.T(lang) });
      this.rebuild();
    },
    theme: function () {
      this.drawAll();
    }
  },
  lifetimes: {
    attached: function () {
      this.load();
    }
  },
  pageLifetimes: {
    show: function () {
      if (this.loadedAt && (state.dirty || Date.now() - this.loadedAt > STALE_MS)) this.load();
    }
  },
  methods: {
    load: function () {
      var self = this;
      return evoCloud.callEvo("mystats", { account: state.account }).then(function (r) {
        if (!r.ok) {
          if (!self._raw) self.setData({ v: null });
          return;
        }
        self.loadedAt = Date.now();
        self._raw = r.data;
        var fetch = !!(r.data.bound && r.data.base_stale) && !(self._triedAt && Date.now() - self._triedAt < BASE_RETRY_MS);
        self._wait = fetch;
        self.rebuild();
        if (fetch) self.fetchBase();
      });
    },
    /** 后台取一次全体玩家的数据：取到了（或者别人刚取过）就重读一遍，没取到把读取中的六维图卡片拿掉 */
    fetchBase: function () {
      var self = this;
      this._triedAt = Date.now();
      evoCloud.callEvo("radar_base", {}).then(function (r) {
        self._wait = false;
        if (r.ok) self.load();
        else self.rebuild();
      });
    },
    /** 换语言时用手上的数据重拼，不再打网络 */
    rebuild: function () {
      if (!this._raw) return;
      var v = view.mineView(this._raw, this.data.T, { radarWait: this._wait });
      var self = this;
      this.setData({ v: v }, function () { self.drawAll(); });
    },
    drawAll: function () {
      var v = this.data.v;
      if (!v) return;
      var c = view.chartColors(this.data.theme);
      var self = this;
      v.cards.forEach(function (card) {
        if (card.kind === "radar" && card.radar) {
          draw.withCanvas(self, "#mine-radar", function (ctx, w, h) { draw.radar(ctx, w, h, card.radar.chart, c, 12); });
        }
        if (card.kind === "mates") {
          card.rows.forEach(function (m, i) {
            if (m.spark) draw.withCanvas(self, "#mine-spark-" + i, function (ctx, w, h) { draw.spark(ctx, w, h, m.spark, c); });
          });
        }
      });
    },
    onOpen: function (e) {
      wx.navigateTo({ url: "/evo/stats/stats?part=" + e.currentTarget.dataset.part });
    }
  }
});

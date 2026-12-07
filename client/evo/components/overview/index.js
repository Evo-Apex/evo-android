/**
 * 「我的战绩」组件（放在「战绩」页顶部切换的第一栏）。
 *
 * 在分包 evo 里、由主包页面异步引用（app.json 的 subpackages + 页面 json 的 componentPlaceholder）：
 * 主包只剩约 120 KB 余量，Evo 的页面、徽章图都放分包，用到时才下载。
 *
 * 读完会发 status 事件（{ bound }）：「战绩」页据此决定默认显示哪一栏（绑定了 Evo 的人先看自己的战绩）。
 */
var i18n = require("../../../utils/i18n.js");
var view = require("../../utils/view.js");
var core = require("../../../utils/core.js");
var evoCloud = require("../../utils/cloud.js");
var state = require("../../utils/state.js");

var STALE_MS = 60 * 1000;   // 切回这一页时，超过 1 分钟就重新读
var EMBLEM_RPX = 160;       // 段位徽章多大（rpx），和 index.wxss 的 .evo-emblem 一样

function chartReading(data, index, T) {
  var row = data.chartRows && data.chartRows[index];
  if (!row) return null;
  var when = view.timeText(row.when, { T: T, today: data.today, yesterday: data.yesterday });
  return { id: row.id, score: core.num(row.score) + " RP", when: when,
    change: row.rp == null ? "" : view.signed(row.rp) + " RP" };
}

Component({
  options: { styleIsolation: "apply-shared" },   // 用 app.wxss 的 .panel / .sec-title / .msg / .langsw

  properties: {
    lang: { type: String, value: "zh" },
    theme: { type: String, value: "dark" }
  },

  data: {
    T: i18n.T("zh"),
    state: "loading",
    error: "",
    range: "30",
    v: null,
    point: null,
    pointIndex: 0,
    plotWidth: 0
  },

  observers: {
    lang: function (lang) {
      this.setData({ T: i18n.T(lang) });
      this.rebuild();
    },
    theme: function () {
      this.drawChart();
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
      else this.drawChart();
    }
  },

  methods: {
    load: function () {
      var self = this;
      var request = this.request = {};
      if (!this._raw) this.setData({ state: "loading" });
      state.dirty = false;
      return evoCloud.callEvo("overview", { account: state.account, range: this.data.range }).then(function (r) {
        if (self.request !== request) return;
        if (!r.ok) {
          // 已经有数据时保留旧的，只提示一下
          if (self._raw) wx.showToast({ title: view.errText(r.code, self.data.T), icon: "none" });
          else self.setData({ state: "error", error: view.errText(r.code, self.data.T) });
          self.triggerEvent("status", { bound: false, failed: true });
          return;
        }
        self.loadedAt = Date.now();
        self._raw = r.data;
        state.account = r.data.account;
        self.rebuild();
        self.triggerEvent("status", { bound: r.data.bound });
      });
    },

    /** 换语言时用手上的数据重拼，不再打网络 */
    rebuild: function () {
      if (!this._raw) return;
      var v = view.overview(this._raw, this.data.T, EMBLEM_RPX);
      var rows = this._raw.chartRows || [];
      var index = rows.findIndex(row => row.id === this.data.point?.id);
      if (index < 0) index = rows.length - 1;
      var self = this;
      this.setData({ v: v, state: v.state, error: "", pointIndex: index,
        point: v.chart ? chartReading(this._raw, index, this.data.T) : null }, function () { self.drawChart(); });
    },

    onChartInput: function (event) {
      var index = Number(event.detail.value);
      if (index === this.data.pointIndex) return;
      var point = chartReading(this._raw, index, this.data.T);
      if (!point) return;
      this.setData({ pointIndex: index, point: point });
      this.drawChart();
    },

    onRange: function (e) {
      var range = e.currentTarget.dataset.range;
      if (range === this.data.range) return;
      this.setData({ range: range });
      this.load();
    },

    onAccount: function (e) {
      var picker = this.data.v && this.data.v.picker;
      if (!picker) return;
      state.account = picker.keys[Number(e.detail.value)];
      this.load();
    },

    onMatch: function (e) {
      wx.navigateTo({ url: "/evo/match/match?id=" + encodeURIComponent(e.currentTarget.dataset.id) });
    },

    onAll: function () {
      wx.navigateTo({ url: "/evo/matches/matches" });
    },

    onReview: function () {
      wx.navigateTo({ url: "/evo/matches/matches?review=1" });
    },

    onScan: function () {
      wx.importEvoRecords();
    },

    /** RP 分数、段位分界线和当前选中的对局。 */
    drawChart: function (attempt) {
      var tries = attempt || 0;
      var chart = this.data.v && this.data.v.chart;
      if (!chart) return;
      var self = this;
      var query = this.createSelectorQuery();
      query.select("#evo-chart-grid").fields({ node: true, size: true });
      query.select("#evo-chart").fields({ node: true });
      query.exec(function (res) {
        if (self.data.v?.chart !== chart) return;
        var item = res && res[0];
        if (!item || !item.node || !item.width || !res[1]?.node) {   // 画布刚放进页面、还没准备好：等一下再画
          if (tries < 10) setTimeout(function () { self.drawChart(tries + 1); }, 100);
          return;
        }
        var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        var dpr = Math.min(info.pixelRatio || 2, 3);
        var w = item.width;
        var h = item.height;
        function prepare(canvas) {
          var width = Math.round(w * dpr);
          var height = Math.round(h * dpr);
          if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
          }
          var ctx = canvas.getContext("2d");
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          return ctx;
        }
        var ctx = prepare(item.node);
        var c = view.chartColors(self.data.theme);
        var labelSize = 12;
        ctx.font = labelSize + "px sans-serif";
        var axisWidth = chart.ticks.reduce(function (size, tick) {
          return Math.max(size, ctx.measureText(tick.label).width + 10);
        }, 8);
        var right = w - axisWidth;
        if (self.data.plotWidth !== right) self.setData({ plotWidth: right });
        var top = labelSize;
        var bottom = h - labelSize;
        var y = function (point) { return top + point * (bottom - top); };
        var n = chart.points.length;
        var xy = chart.points.map(function (p, i) { return [(i / (n - 1)) * right, y(p)]; });

        ctx.lineWidth = 1;
        ctx.strokeStyle = c.grid;
        ctx.fillStyle = c.label;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        chart.ticks.forEach(function (tick, index) {
          var py = y(tick.y);
          if (index === 0 || index === chart.ticks.length - 1) {
            ctx.beginPath();
            ctx.moveTo(0, py);
            ctx.lineTo(right, py);
            ctx.stroke();
          }
          ctx.fillText(tick.label, w, py);
        });

        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = c.grid;
        ctx.lineWidth = 1;
        chart.lines.forEach(function (l) {
          ctx.beginPath();
          ctx.moveTo(0, y(l.y));
          ctx.lineTo(right, y(l.y));
          ctx.stroke();
        });
        ctx.setLineDash([]);

        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        chart.lines.forEach(function (l) {   // 分界线的名字写在线的左上方，垫一块卡片底色
          var labelY = Math.max(labelSize, y(l.y) - 2);
          if (labelY - labelSize < 0) labelY = labelSize + 2;
          var tw = ctx.measureText(l.name).width;
          ctx.fillStyle = c.card;
          if (typeof ctx.roundRect === "function") {
            ctx.beginPath();
            ctx.roundRect(0, labelY - 13, tw + 8, 15, 4);
            ctx.fill();
          } else {
            ctx.fillRect(0, labelY - 13, tw + 8, 15);
          }
          ctx.fillStyle = c.label;
          ctx.fillText(l.name, 4, labelY);
        });

        ctx = prepare(res[1].node);
        ctx.beginPath();
        ctx.moveTo(0, bottom);
        xy.forEach(function (p) { ctx.lineTo(p[0], p[1]); });
        ctx.lineTo(right, bottom);
        ctx.closePath();
        var fill = ctx.createLinearGradient(0, top, 0, bottom);
        fill.addColorStop(0, c.line + "40");
        fill.addColorStop(1, c.line + "00");
        ctx.fillStyle = fill;
        ctx.fill();

        ctx.beginPath();
        xy.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); });
        ctx.strokeStyle = c.line;
        ctx.lineWidth = 2;
        ctx.lineJoin = "round";
        if (self.data.theme === "dark") {
          ctx.shadowColor = c.line;
          ctx.shadowBlur = 5;
        }
        ctx.stroke();
        ctx.shadowBlur = 0;

        var end = xy[self.data.pointIndex] || xy[xy.length - 1];
        ctx.save();
        ctx.globalAlpha = .45;
        ctx.setLineDash([3, 4]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(end[0], top);
        ctx.lineTo(end[0], bottom);
        ctx.stroke();
        ctx.restore();
        ctx.beginPath();
        ctx.arc(end[0], end[1], 3.5, 0, Math.PI * 2);
        ctx.fillStyle = c.line;
        ctx.fill();


      });
    }
  }
});

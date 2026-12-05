/**
 * 首页「我的数据」的两种图（2026-11-15）：六维图、上分队友每行后面的 RP 小曲线。画在 canvas（type="2d"）上，
 * 颜色来自 view.chartColors(theme)（canvas 读不到 CSS 变量）。数字由 view.js 拼好，这里只管画。
 */

/** 找到画布、按屏幕像素比放大；画布刚放进页面还没准备好时等一下再试（同「我的战绩」的走势图） */
function withCanvas(scope, selector, draw, attempt) {
  var tries = attempt || 0;
  scope.createSelectorQuery().select(selector).fields({ node: true, size: true }).exec(function (res) {
    var item = res && res[0];
    if (!item || !item.node || !item.width) {
      if (tries < 10) setTimeout(function () { withCanvas(scope, selector, draw, tries + 1); }, 100);
      return;
    }
    var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    var dpr = info.pixelRatio || 2;
    var canvas = item.node;
    var ctx = canvas.getContext("2d");
    canvas.width = item.width * dpr;
    canvas.height = item.height * dpr;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, item.width, item.height);
    draw(ctx, item.width, item.height);
  });
}

/**
 * 六维图（同 Evo 窗口）：四圈六边形和六条辐条；平均是虚线（--prog），你是红色实线 + 淡红底 + 顶点圆点。
 * chart：{ labels: [6 个字], you: [0–1 或 null], avg: [0–1] 或 null }。你读不到的那一项不画点、连线跳过它。
 * fontPx：顶点字的大小（px）；字写在顶点外面，图按画布大小留出字的位置。
 */
function radar(ctx, w, h, chart, c, fontPx) {
  var n = chart.labels.length;
  var font = fontPx || 12;
  ctx.font = font + "px sans-serif";
  var gap = 5;
  var cx = w / 2;
  var cy = h / 2;
  var dir = function (i) {
    var angle = -Math.PI / 2 + i * 2 * Math.PI / n;
    return [Math.cos(angle), Math.sin(angle)];
  };
  // 半径：每个顶点外面的字都要放得下（左右两边的按字宽算，正上下的按一行字高算）
  var r = Math.min(cx, cy);
  chart.labels.forEach(function (t, i) {
    var d = dir(i);
    if (Math.abs(d[0]) > 0.01) r = Math.min(r, (cx - gap - ctx.measureText(t).width - 2) / Math.abs(d[0]));
    if (Math.abs(d[1]) > 0.99) r = Math.min(r, cy - gap - font - 2);
    else r = Math.min(r, (cy - font / 2 - 2) / Math.abs(d[1] || 1));
  });
  r = Math.max(10, r);
  var at = function (i, k) {
    var d = dir(i);
    return [cx + k * r * d[0], cy + k * r * d[1]];
  };
  // 读不到的那一项跳过，只连读得到的顶点（同 Evo radar.view 的 you_points）
  var poly = function (values) {
    ctx.beginPath();
    var first = true;
    values.forEach(function (v, i) {
      if (v === null) return;
      var p = at(i, v);
      if (first) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
      first = false;
    });
    ctx.closePath();
  };
  // 网格：四圈 + 辐条，压得很淡
  ctx.strokeStyle = c.grid;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = 1;
  [0.25, 0.5, 0.75, 1].forEach(function (k) { poly(chart.labels.map(function () { return k; })); ctx.stroke(); });
  for (var i = 0; i < n; i++) {
    var end = at(i, 1);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(end[0], end[1]);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // 平均（虚线）
  if (chart.avg) {
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = c.avg;
    ctx.lineWidth = 1.5;
    poly(chart.avg);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // 你
  poly(chart.you);
  ctx.globalAlpha = 0.18;
  ctx.fillStyle = c.line;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = c.line;
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.stroke();
  chart.you.forEach(function (v, k) {
    if (v === null) return;
    var p = at(k, v);
    ctx.beginPath();
    ctx.arc(p[0], p[1], 2.5, 0, Math.PI * 2);
    ctx.fillStyle = c.line;
    ctx.fill();
  });
  // 顶点的字：正上方的写在上面、正下方的写在下面，其余左右两边（同 Evo radar._side）
  ctx.fillStyle = c.label;
  chart.labels.forEach(function (t, k) {
    var p = at(k, 1);
    var dx = p[0] - cx;
    if (Math.abs(dx) < 1) {
      ctx.textAlign = "center";
      ctx.textBaseline = p[1] < cy ? "bottom" : "top";
      ctx.fillText(t, p[0], p[1] + (p[1] < cy ? -gap : gap));
    } else {
      ctx.textAlign = dx > 0 ? "left" : "right";
      ctx.textBaseline = "middle";
      ctx.fillText(t, p[0] + (dx > 0 ? gap : -gap), p[1]);
    }
  });
}

/**
 * RP 小曲线（同 Evo 队友表每行后面的）：累计 RP 从 0 开始，每条线上下左右各自占满、只看起伏；
 * 0 那条线是虚线；线是灰色，终点圆点涨了是绿、跌了是红（旁边另写累计数字，颜色不单独表意）。
 */
function spark(ctx, w, h, totals, c) {
  var pad = 3;
  var high = Math.max.apply(null, totals);
  var low = Math.min.apply(null, totals);
  var span = high - low || 1;
  var y = function (v) { return pad + (high - v) / span * (h - 2 * pad); };
  var x = function (i) { return pad + i / (totals.length - 1) * (w - 2 * pad); };
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = c.grid;
  ctx.globalAlpha = 0.5;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y(0));
  ctx.lineTo(w, y(0));
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.beginPath();
  totals.forEach(function (v, i) { if (i) ctx.lineTo(x(i), y(v)); else ctx.moveTo(x(i), y(v)); });
  ctx.strokeStyle = c.label;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.stroke();
  var last = totals[totals.length - 1];
  ctx.beginPath();
  ctx.arc(x(totals.length - 1), y(last), 2.5, 0, Math.PI * 2);
  ctx.fillStyle = last >= 0 ? c.up : c.down;
  ctx.fill();
}

module.exports = { withCanvas: withCanvas, radar: radar, spark: spark };

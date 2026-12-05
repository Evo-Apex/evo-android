const i18n = require("../../utils/i18n.js");
const theme = require("../../utils/theme.js");

const PLATFORMS = {
  bilibili: { label: "B站", en: "Bilibili", room: /^[0-9]{1,24}$/ },
  douyu: { label: "斗鱼", en: "Douyu", room: /^[0-9]{1,24}$/ },
  douyin: { label: "抖音", en: "Douyin", room: /^[A-Za-z0-9_]{1,24}$/ },
  huya: { label: "虎牙", en: "Huya", room: /^[0-9]{1,24}$/ },
  twitch: { label: "Twitch", en: "Twitch", room: /^[A-Za-z0-9_]{1,25}$/ },
};

function copy(lang) {
  return lang === "en" ? {
    title: "Watch live", event: "Event", main: "Main broadcasts", players: "Player POVs",
    loading: "Loading the event schedule…", failed: "Could not load the event schedule.",
    retry: "Retry", empty: "There are no events with stream links.",
    team: "Team", more: "Show all broadcasts", less: "Show fewer broadcasts",
    upcoming: "Upcoming", scheduled: "In progress", ended: "Ended",
  } : {
    title: "看直播", event: "选择赛事", main: "主舞台", players: "选手第一视角",
    loading: "正在加载赛事…", failed: "暂时无法加载赛事。",
    retry: "重试", empty: "暂无附带直播间的赛事。",
    team: "选择战队", more: "查看全部直播间", less: "收起直播间",
    upcoming: "即将开始", scheduled: "赛程进行中", ended: "已结束",
  };
}

function channel(entry, lang) {
  const stream = entry?.stream;
  const useTwitch = entry?.platform === "none" && stream?.platform === "twitch";
  const { platform, room } = (useTwitch ? stream : entry) || {};
  const info = Object.hasOwn(PLATFORMS, platform) && PLATFORMS[platform];
  const name = typeof entry?.name === "string" ? entry.name.trim() : "";
  if (!name || !info || typeof room !== "string" || !info.room.test(room)) return null;
  return { id: platform + "-" + room.toLowerCase(), platform, room, name, label: lang === "en" ? info.en : info.label };
}

function channels(entries, lang, seen = new Set()) {
  return entries.flatMap((entry) => {
    const item = channel(entry, lang);
    if (!item || seen.has(item.id)) return [];
    seen.add(item.id);
    return [item];
  });
}

function schedule(data, lang) {
  if (!Array.isArray(data.events) || !Array.isArray(data.players)) throw new Error("Invalid schedule");
  const players = new Map();
  for (const entry of data.players) {
    const team = entry?.team;
    if (typeof team !== "string" || !team) continue;
    if (!players.has(team)) players.set(team, []);
    players.get(team).push(entry);
  }
  const locale = lang === "en" ? "en" : "zh-CN";
  const time = new Intl.DateTimeFormat(locale, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const now = Date.now();
  const labels = copy(lang);
  const names = new Set();
  const events = [];
  for (const entry of data.events) {
    if (typeof entry?.id !== "string" || typeof entry.name !== "string" || !entry.name.trim()) continue;
    const start = Date.parse(entry.start);
    const end = Date.parse(entry.end);
    if (!Number.isFinite(start) || !(end > start) || names.has(entry.id)) continue;
    const main = channels(Array.isArray(entry.main) ? entry.main : [], lang);
    const seen = new Set(main.map((item) => item.id));
    const teamNames = Array.isArray(entry.teams) ? new Set(entry.teams) : [];
    const teams = [];
    for (const name of teamNames) {
      const rooms = channels(players.get(name) || [], lang, seen);
      if (rooms.length) teams.push({ name, rooms });
    }
    if (!main.length && !teams.length) continue;
    const status = now < start ? "upcoming" : now < end ? "scheduled" : "ended";
    const when = time.format(start);
    names.add(entry.id);
    events.push({
      id: entry.id, name: entry.name, start, status, statusLabel: labels[status],
      option: entry.name + " · " + when, when, stage: typeof entry.stage === "string" ? entry.stage : "", main, teams,
    });
  }
  const rank = { scheduled: 0, upcoming: 1, ended: 2 };
  return events.sort((a, b) => rank[a.status] - rank[b.status]
    || (a.status === "upcoming" ? a.start - b.start : b.start - a.start));
}

Page({
  data: {
    lang: "zh", theme: "", copy: {},
    state: "loading", events: [], eventIndex: 0, teamIndex: 0, showAll: false,
  },

  onLoad() {
    const lang = i18n.getLang();
    const labels = copy(lang);
    this.setData({ lang, theme: theme.getTheme(), copy: labels });
    wx.setNavigationBarTitle({ title: labels.title });
    this.loadSchedule();
  },

  async loadSchedule() {
    this.setData({ state: "loading" });
    try {
      const events = schedule(await window.fetchEvoEsports(), this.data.lang);
      this.setData({ events, eventIndex: 0, teamIndex: 0, showAll: false, state: events.length ? "ready" : "empty" });
    } catch {
      this.setData({ state: "error" });
    }
  },

  selectEvent(e) {
    const eventIndex = Number(e.detail.value);
    if (this.data.events[eventIndex]) this.setData({ eventIndex, teamIndex: 0, showAll: false });
  },

  selectTeam(e) {
    const teamIndex = Number(e.detail.value);
    if (this.data.events[this.data.eventIndex]?.teams[teamIndex]) this.setData({ teamIndex });
  },

  toggleBroadcasts() {
    this.setData({ showAll: !this.data.showAll });
  },

  openStream(e) {
    const { platform, room, name } = e.currentTarget.dataset;
    window.PaiquanAndroid?.openStream?.(platform, room, name, this.data.lang === "en");
  },
});

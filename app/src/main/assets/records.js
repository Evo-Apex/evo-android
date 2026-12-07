(() => {
  let database;
  let storedRows;
  let ranks;

  function rankConfig() {
    if (!ranks) {
      ranks = fetch("/evo-ranks.json").then(response => {
        if (!response.ok) throw new Error("rank_config");
        return response.json();
      }).catch(error => { ranks = null; throw error; });
    }
    return ranks;
  }

  function rankBounds(config) {
    // Predator shares the Master threshold and has a separate live cutoff.
    return config.tiers.flatMap(tier => tier.starts
      ? tier.starts.map((start, index) => [start, tier.name + " " + config.divisions[index]])
      : tier.name === "Apex 猎杀者" ? [] : [[tier.start, tier.name]]);
  }

  function open() {
    if (!database) {
      database = new Promise((resolve, reject) => {
        const request = indexedDB.open("evo-match-history", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("matches", { keyPath: "_id" });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }).catch((error) => {
        database = null;
        throw error;
      });
    }
    return database;
  }

  async function rows() {
    if (!storedRows) {
      const db = await open();
      storedRows = new Promise((resolve, reject) => {
        const read = db.transaction("matches").objectStore("matches").getAll();
        read.onsuccess = () => resolve(read.result.sort(window.paiquanRequire("evo/utils/stats.js").byTime("ended_at")));
        read.onerror = () => reject(read.error);
      }).catch((error) => {
        storedRows = null;
        throw error;
      });
    }
    return storedRows;
  }

  async function save(imported) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("matches", "readwrite");
      const store = transaction.objectStore("matches");
      const keys = store.getAllKeys();
      let added = 0;
      keys.onsuccess = () => {
        const previous = new Set(keys.result);
        for (const row of imported) {
          if (!previous.has(row._id)) added++;
          store.put(row);
        }
      };
      transaction.oncomplete = () => {
        storedRows = null;
        resolve({ added, existing: imported.length - added });
      };
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async function query(event) {
    const S = window.paiquanRequire("evo/utils/stats.js");
    const all = await rows();
    const names = [...new Set(all.map((row) => row.player_key).filter(Boolean))];
    const accounts = names.map((name) => ({ name, keys: new Set([name]) }));
    const defaultOnly = event.action === "home" || event.action === "mystats";
    const view = S.accountView(accounts, all, defaultOnly && event.account === "all" ? null : event.account);
    const visible = S.onlyAccount(all, view.filter);
    const now = S.localNow(-new Date().getTimezoneOffset());
    const base = { ok: true, bound: all.length > 0, account: view.current, accounts: S.publicAccounts(view),
      today: now.date, yesterday: now.yesterday, total: visible.length };
    const reviewCount = visible.filter((row) => row.needs_review).length;
    const today = visible.filter((row) => row.ended_at >= S.dayStartText(now));
    switch (event.action) {
      case "status": return base;
      case "me": return { ...base, wins: S.winCount(visible),
        peak: S.seasonPeak(visible, [], S.seasonStartText(-new Date().getTimezoneOffset())) };
      case "matches": {
        const mode = S.MODES.includes(event.mode) ? event.mode : null;
        const list = visible.filter((row) => (!mode || row.mode === mode) && (!event.review || row.needs_review)).reverse();
        const page = Math.max(1, Number.isSafeInteger(event.page) ? event.page : 1);
        const size = 30;
        return { ...base, mode, page, total: list.length, review: event.review === true, review_count: reviewCount,
          pages: Math.max(1, Math.ceil(list.length / size)), rows: list.slice((page - 1) * size, page * size).map(S.rowData) };
      }
      case "match": {
        const match = all.find((row) => row._id === event.id);
        return match ? { ...base, match: S.detailData(match) } : { ok: false, error: "not_found" };
      }
      case "overview": {
        const range = event.range === "all" ? "all" : "30";
        const inRange = range === "all" ? visible : visible.slice(-30);
        const scored = view.current === "all" ? [] : inRange.filter(row => Number.isInteger(row.rank_score));
        const bounds = scored.length > 1 ? rankBounds(await rankConfig()) : [];
        return { ...base, range, rank: S.rankCard(visible, []), chart: S.rpChart(scored, [], bounds),
          chartRows: scored.map(row => ({ id: row._id, score: row.rank_score, when: row.ended_at, rp: row.rp_delta })),
          range_rp: S.rpSum(inRange), today_rp: S.rpSum(today), today_games: today.length,
          stats: S.groupNumbers(inRange), review_count: reviewCount, legends: S.legendBars(inRange),
          recent: visible.slice(-5).reverse().map(S.rowData) };
      }
      case "home": {
        const rank = S.rankCard(visible, []);
        const step = rank?.score == null ? null : S.rankStep(rank.score, rankBounds(await rankConfig()));
        return { ...base, name: view.accounts.find((entry) => entry.key === view.current)?.name || names[0],
          rank, step, day: S.dayNumbers(today), last: visible.length ? S.rowData(visible.at(-1)) : null };
      }
      default: return { ok: false, error: "unsupported" };
    }
  }

  async function importFile() {
    const bytes = await fetch("/_evo/import", { cache: "no-store" }).then((response) => {
      if (!response.ok) throw new Error("read_error");
      return response.arrayBuffer();
    }).catch(() => { throw new Error("read_error"); });
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (_) {
      throw new Error("invalid_csv");
    }
    const { rows: imported, skipped } = window.paiquanRequire("evo/utils/csv-import.js").parse(text, await rankConfig());
    const saved = await save(imported).catch(() => { throw new Error("save_error"); });
    return { ...saved, skipped };
  }

  window.evoRecords = { rows, query, importFile };
})();

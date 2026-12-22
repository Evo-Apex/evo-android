(() => {
  let database;
  let storedRows;
  let cloudAccount = null;
  let ranks;

  function legacyAccountKey(name) {
    let key = String(name || "").replace(/\s+/g, "");
    key = key.replace(/^[\[【［(（][^\]】］)）]{1,6}[\]】］)）]/, "") || key;
    return key.replace(/[1I]/g, "l");
  }

  function normalizeLegacyRow(row) {
    if (!row || row.account_key || !row.player_name) return row;
    return { ...row, player_key: "name:" + legacyAccountKey(row.player_name), account_name: row.account_name || row.player_name };
  }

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
        const request = indexedDB.open("evo-match-history", 2);
        request.onupgradeneeded = (event) => {
          const db = request.result;
          if (event.oldVersion === 0) db.createObjectStore("matches", { keyPath: "_id" });
          db.createObjectStore("cloudMatches", { keyPath: ["_account", "_device", "match_id"] })
            .createIndex("account", "_account");
          db.createObjectStore("cloudCursors");
        };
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
      const account = cloudAccount;
      const read = open().then((db) => {
        const transaction = db.transaction(["matches", "cloudMatches"]);
        const manual = requestResult(transaction.objectStore("matches").getAll());
        const synced = account ? requestResult(transaction.objectStore("cloudMatches").index("account").getAll(account)) : [];
        return Promise.all([manual, synced]);
      }).then(([manual, synced]) => {
        if (account !== cloudAccount) return rows();
        const matches = new Map(manual.map((row) => [row._id, normalizeLegacyRow(row)]));
        const matchKey = (row) => JSON.stringify([row.started_at, row.ended_at, row.player_name]);
        const cloudKeys = new Map();
        const localKeys = new Map([...matches].map(([id, row]) => [matchKey(row), id]));
        for (const row of synced) {
          const key = matchKey(row);
          const localId = localKeys.get(key);
          if (localId !== undefined) matches.delete(localId);
          cloudKeys.set(key, row);
        }
        for (const row of cloudKeys.values()) matches.set(row._id, row);
        return [...matches.values()].sort(window.paiquanRequire("evo/utils/stats.js").byTime("ended_at"));
      }).catch((error) => {
        if (storedRows === read) storedRows = null;
        throw error;
      });
      storedRows = read;
    }
    return storedRows;
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function useCloudAccount(account) {
    if (cloudAccount === account) return false;
    cloudAccount = account;
    storedRows = null;
    return true;
  }

  async function cloudCursor(account) {
    const db = await open();
    return (await requestResult(db.transaction("cloudCursors").objectStore("cloudCursors").get(account))) ?? 0;
  }

  async function updateCloud(account, update) {
    if (!Array.isArray(update.changes) || !Number.isSafeInteger(update.cursor) || update.cursor < 0) {
      throw new Error("bad_response");
    }
    const parser = window.paiquanRequire("evo/utils/csv-import.js");
    const config = await rankConfig();
    const rows = update.changes.map(({ device, id, record }) => {
      if (typeof device !== "string" || !/^[0-9a-f]{32}$/.test(device) ||
          !Number.isSafeInteger(id) || id < 1 || (record !== null && record?.match_id !== id)) {
        throw new Error("bad_response");
      }
      return { key: [account, device, id], row: record === null ? null : {
        ...parser.fromSync(record, config), _id: "cloud:" + device + ":" + id, _account: account, _device: device,
      } };
    });
    const db = await open();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(["cloudMatches", "cloudCursors"], "readwrite");
      const matches = transaction.objectStore("cloudMatches");
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
      for (const { key, row } of rows) {
        if (row) matches.put(row);
        else matches.delete(key);
      }
      transaction.objectStore("cloudCursors").put(update.cursor, account);
    });
    storedRows = null;
  }

  async function clearCloud() {
    useCloudAccount(null);
    const db = await open();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(["cloudMatches", "cloudCursors"], "readwrite");
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore("cloudMatches").clear();
      transaction.objectStore("cloudCursors").clear();
    });
  }

  async function applyLanSync(device, update) {
    if (typeof device !== "string" || !/^[0-9a-f]{32}$/.test(device) ||
        !Array.isArray(update.changes)) throw new Error("bad_response");
    const parser = window.paiquanRequire("evo/utils/csv-import.js");
    const config = await rankConfig();
    const rows = update.changes.map(({ id, record }) => {
      if (!Number.isSafeInteger(id) || id < 1 || (record !== null && record?.match_id !== id)) {
        throw new Error("bad_response");
      }
      return record === null ? null : {
        ...parser.fromSync(record, config), _id: "lan:" + device + ":" + id,
      };
    });
    const db = await open();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction("matches", "readwrite");
      const store = transaction.objectStore("matches");
      const keys = store.getAllKeys();
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
      if (update.reset) {
        keys.onsuccess = () => keys.result
          .filter(key => typeof key === "string" && key.startsWith("lan:" + device + ":"))
          .forEach(key => store.delete(key));
      }
      update.changes.forEach(({ id, record }, index) => {
        const key = "lan:" + device + ":" + id;
        if (record === null) store.delete(key);
        else store.put(rows[index]);
      });
    });
    storedRows = null;
  }

  function accountGroups(all) {
    const groups = new Map();
    for (const row of all) {
      if (!row.player_key) continue;
      const key = String(row.player_key);
      let group = groups.get(key);
      if (!group) {
        group = { name: row.account_name || row.player_name || key, keys: new Set([key]), last: "" };
        groups.set(key, group);
      }
      const name = row.account_name || row.player_name;
      if (name && (row.ended_at || "") >= group.last) {
        group.name = name;
        group.last = row.ended_at || "";
      }
    }
    return [...groups.values()].map(({ name, keys }) => ({ name, keys }));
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
    const accounts = accountGroups(all);
    const names = accounts.map((entry) => entry.name);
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

  window.evoRecords = { rows, query, importFile, useCloudAccount, cloudCursor, updateCloud,
    applyLanSync, clearCloud };
})();

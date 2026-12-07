(() => {
  const success = (data) => ({ ok: true, kind: "ok", data });
  const missing = () => ({ ok: false, kind: "unsupported", message: "" });
  const cache = new Map();

  function request(path, ttl) {
    const cached = cache.get(path);
    if (cached && cached.until > Date.now()) return cached.promise;
    const promise = fetch("/_evo/" + path).then((response) => {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    }).catch((error) => { cache.delete(path); throw error; });
    cache.set(path, { promise, until: Date.now() + ttl });
    return promise;
  }

  function rotation(data) {
    const core = window.paiquanRequire("utils/core.js");
    const entry = (slot) => slot && { ...slot, eventName: slot.event };
    const modes = Object.fromEntries(Object.entries(data.modes || {})
      .map(([mode, slots]) => [mode, { current: entry(slots.current), next: entry(slots.next) }]));
    return success({ modes: core.normalizeRotation(modes).filter((mode) => Object.hasOwn(modes, mode.def.id)), unknownKeys: [] });
  }

  function predator(data) {
    const pc = data.pc;
    if (!pc?.val) return missing();
    return success({ group: { key: "RP", plats: [{
      code: "PC", label: "PC", rp: pc.val, masters: pc.masters, predCount: pc.found,
      updatedAt: pc.updated ? pc.updated * 1000 : null,
    }] } });
  }

  function seasonSnapshot() {
    const snapshot = window.paiquanRequire("data/algs_data.js");
    const supported = [
      ["s1pl", "league", "Y6-Split1-Pro-League-APAC_S"],
      ["s1po", "playoffs", "Y6-Split1-ALGS-Playoffs-Global"],
      ["s2pl", "league", "Y6-Split2-Pro-League-APAC_S"],
      ["s2po", "playoffs", "Y6-Split2-ALGS-Playoffs-Global"],
      ["champ", "championship", "Y6-ALGS-Championships-Global"],
    ];
    const finished = window.paiquanRequire("data/match_result_data.js");
    const next = window.paiquanRequire("data/next_match_data.js");
    const stages = supported.flatMap(([key, kind, id]) => {
      const event = snapshot.events.find((item) => item.id === id);
      if (!event && key !== "s2po") return [];
      const rows = event?.standings || finished.standings;
      const results = rows.map(({ rank, team }) => ({ place: String(rank), team }));
      const stage = { key, kind, name: event?.id || finished.event.name, results, teams: event?.teams || finished.event.teams };
      if (key === "s2po") {
        const day = (item) => new Date(item.at * 1000).toISOString().slice(0, 10);
        stage.start = day(next.schedule[0]);
        stage.end = day(next.schedule.at(-1));
        stage.winner = finished.champion.team;
      }
      return [stage];
    });
    const logos = new Map(next.groups.flatMap(group => group.teams.map(team => [team.name, team.icon])));
    const names = new Set(stages.flatMap(stage => stage.results.map(row => row.team)));
    const teams = Array.from(names, team => ({ team, logo: logos.get(team) || "" }));
    const final = { team: finished.champion.team, points: finished.champion.points,
      logo: logos.get(finished.champion.team), updated: finished.updated };
    return stages.length ? success({ year: 6, stages, teams, minor: [], cnTeams: [], snapshot: true, final }) : missing();
  }

  function rosterSnapshot() {
    const next = window.paiquanRequire("data/next_match_data.js");
    const finished = window.paiquanRequire("data/match_result_data.js");
    const places = new Map(finished.standings.map((row) => [row.team.toLowerCase(), String(row.rank)]));
    const teams = next.groups.flatMap((group) => group.teams.map((team) => ({
      team: team.name,
      teamLogo: team.icon || "",
      place: places.get(team.name.toLowerCase()) || "",
      teamPage: "",
      players: (team.players || []).map((player) => ({
        id: player.name,
        nat: player.country || "",
        input: player.input || "",
        page: "",
      })),
    })));
    return teams.length ? success({ teams }) : missing();
  }

  window.callPaiquanData = async (service, payload) => {
    if (service === "evo_mp") {
      try { return await window.evoRecords.query(payload); }
      catch { return { ok: false, error: "local_read" }; }
    }
    if (service !== "apex") return missing();
    try {
      switch (payload?.action) {
        case "rotation": return rotation(await request("maps", 25_000));
        case "predator": return predator(await request("predator", 60_000));
        case "proSeason": return seasonSnapshot();
        case "proRoster": return rosterSnapshot();
        default: return missing();
      }
    } catch {
      return { ok: false, kind: "network", message: "" };
    }
  };
})();

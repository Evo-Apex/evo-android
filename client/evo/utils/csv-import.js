// Reads the UTF-8 CSV produced by Evo's storage.write_csv().
const NUMBERS = [
  'placement', 'squad_kills', 'kills', 'assists', 'knockdowns', 'participation',
  'damage', 'survival_time', 'revives', 'respawns', 'rp_delta', 'rank_progress',
]
const TEXT = ['started_at', 'map', 'mode', 'legend', 'rp_source', 'rank_tier', 'rank_division', 'review_note']

// 旧 CSV 没有桌面端的账号对照表。这里至少收拢空格、战队标签和 1/l/I 的 OCR 差异，
// 新的局域网同步记录会用桌面端明确传来的 account_key 覆盖这个回退值。
function legacyAccountKey(name) {
  let key = String(name || '').replace(/\s+/g, '')
  key = key.replace(/^[\[【［(（][^\]】］)）]{1,6}[\]】］)）]/, '') || key
  return key.replace(/[1I]/g, 'l')
}

function* records(text) {
  let fields = []
  let field = ''
  let quoted = false
  let closed = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++; continue }
      if (char === '"') { quoted = false; closed = true; continue }
      field += char
      continue
    }
    if (char === ',') {
      fields.push(field)
      field = ''
      closed = false
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++
      fields.push(field)
      yield fields
      fields = []
      field = ''
      closed = false
    } else if (char === '"' && !field && !closed) {
      quoted = true
    } else {
      if (closed || char === '"') throw new Error('invalid_csv')
      field += char
    }
  }
  if (quoted) throw new Error('invalid_csv')
  if (field || fields.length || closed) yield fields.concat(field)
}

function integer(value) {
  if (!/^-?\d+$/.test(value || '')) return null
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : null
}

function validEndTime(value) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value || '')) return false
  const iso = value.replace(' ', 'T') + '.000Z'
  const time = Date.parse(iso)
  return Number.isFinite(time) && new Date(time).toISOString() === iso
}

function rankScore(row, ranks) {
  const tier = ranks.tiers.find((item) => item.name === row.rank_tier)
  if (!tier || row.rank_progress === null || row.rank_progress < 0) return null
  if (!tier.starts) return row.rank_progress >= tier.start ? row.rank_progress : tier.start + row.rank_progress
  const division = ranks.divisions.indexOf(row.rank_division)
  return division < 0 ? null : tier.starts[division] + row.rank_progress
}

function parse(text, ranks) {
  const input = records(text.replace(/^\uFEFF/, ''))
  const header = input.next().value || []
  const columns = new Map(header.map((name, index) => [name.trim(), index]))
  if (columns.size !== header.length ||
      !['match_id', 'ended_at', 'player_name', 'mode'].every((name) => columns.has(name))) {
    throw new Error('invalid_csv')
  }
  const rows = new Map()
  let skipped = 0
  for (const fields of input) {
    if (fields.every((value) => value === '')) continue
    const get = (name) => fields[columns.get(name)]?.trim() || null
    const matchId = integer(get('match_id'))
    const ended = get('ended_at')
    if (fields.length !== header.length || matchId === null || matchId < 1 || !validEndTime(ended)) {
      skipped++
      continue
    }
    const playerName = get('player_name')
    const id = JSON.stringify([matchId, get('started_at'), ended, playerName])
    const playerKey = playerName ? 'name:' + legacyAccountKey(playerName) : null
    const row = { _id: id, match_id: matchId, ended_at: ended, player_name: playerName,
      player_key: playerKey, account_key: null, account_name: playerName }
    for (const key of NUMBERS) row[key] = integer(get(key))
    for (const key of TEXT) row[key] = get(key)
    row.needs_review = get('needs_review') === '1'
    row.rank_score = rankScore(row, ranks)
    rows.set(id, row)
  }
  if (!rows.size) throw new Error(skipped ? 'invalid_csv' : 'empty_csv')
  return { rows: [...rows.values()], skipped }
}

function fromSync(record, ranks) {
  const row = { ...record }
  for (const key of [...TEXT, 'ended_at', 'player_name']) row[key] = row[key]?.trim() || null
  row.account_key = typeof record.account_key === 'string' && record.account_key ? record.account_key : null
  row.account_name = typeof record.account_name === 'string' && record.account_name.trim()
    ? record.account_name.trim() : row.player_name
  row.player_key = row.account_key || (row.player_name ? 'name:' + legacyAccountKey(row.player_name) : null)
  row.mates = Array.isArray(record.mates) ? record.mates.map((mate) => {
    if (!mate || typeof mate !== 'object') return null
    const result = {}
    for (const key of ['slot', 'name', 'player_id', 'legend']) {
      result[key] = typeof mate[key] === 'string' ? mate[key].trim() || null : null
    }
    for (const key of ['kills', 'assists', 'knockdowns', 'damage', 'survival_time', 'revives', 'respawns']) {
      result[key] = Number.isSafeInteger(mate[key]) ? mate[key] : null
    }
    return result
  }).filter(Boolean) : []
  row.needs_review = row.needs_review === 1
  row.rank_score = rankScore(row, ranks)
  return row
}

module.exports = { parse, fromSync }

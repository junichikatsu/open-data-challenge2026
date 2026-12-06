// @ts-check
/**
 * 「逃げ道」データの生成。舎人ライナー各駅から徒歩圏のバス停・電停と、その時刻表を 1 ファイルにまとめる。
 *
 *   npm run data        # data/generated/escape.json を作る（.env の ODPT_CHALLENGE_TOKEN を使う）
 *
 * データの出どころ:
 *   - 東京都交通局（ライナー駅・都営バス・都電）: api-public.odpt.org（キー不要・CC BY 4.0）
 *   - 国際興業バス: api-challenge.odpt.org（チャレンジ用トークンが必要・チャレンジ限定ライセンス）
 *
 * 生成物にはチャレンジ限定データが入るので、リポジトリには入れない（.gitignore 済み）。
 * トークンが無い場合は都営分だけで生成する（北側の駅の逃げ道が欠ける）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const outPath = join(here, '../data/generated/escape.json')

const PUB = 'https://api-public.odpt.org/api/v4'
const CH = 'https://api-challenge.odpt.org/api/v4'
const token = (process.env.ODPT_CHALLENGE_TOKEN ?? '').trim()
const hasToken = token !== '' && token !== 'change-me'

const RAILWAY = 'odpt.Railway:Toei.NipporiToneri'
const WALK_LIMIT_M = 300
// ライナー単独駅（ここへ着いても乗り換えにならない）。日暮里・西日暮里は JR 等に乗り換えられるので含めない
const LINER_ONLY = new Set([
  '赤土小学校',
  '熊野',
  '足立小台',
  '扇大橋',
  '高野',
  '江北',
  '西新井大師西',
  '谷在家',
  '舎人公園',
  '舎人',
  '見沼代親水公園',
])

/** @param {string} base @param {string} path @param {boolean} [withKey] @returns {Promise<any[]>} */
async function get(base, path, withKey = false) {
  const url = `${base}/${path}${withKey ? `${path.includes('?') ? '&' : '?'}acl:consumerKey=${token}` : ''}`
  for (let attempt = 1; ; attempt++) {
    // キー不要の公開 API は連続して叩くと 429 を返す（2026-12-05 実測）。間隔を空ける
    await new Promise((r) => setTimeout(r, 500))
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) })
      // URL にはトークンが入るので、エラーには path だけを出す
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return /** @type {any[]} */ (await res.json())
    } catch (err) {
      if (attempt >= 6) throw new Error(`${path.split('?')[0]} の取得に失敗: ${err instanceof Error ? err.message : err}`)
      await new Promise((r) => setTimeout(r, 5000 * attempt))
    }
  }
}

/** @param {number} lat1 @param {number} lon1 @param {number} lat2 @param {number} lon2 */
function distM(lat1, lon1, lat2, lon2) {
  const r = (/** @type {number} */ x) => (x * Math.PI) / 180
  const h = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2
  return Math.round(12_742_000 * Math.asin(Math.sqrt(h)))
}

/** 全角英数を半角にし、読みがなの括弧を落とす @param {string} s */
const clean = (s) =>
  s
    .normalize('NFKC')
    .replace(/\(.*?\)/g, '')
    .trim()

/** "HH:MM" → その運行日の 0 時からの分。深夜便（0〜2 時台）は 24 時以降として扱う @param {string} t @param {boolean} [midnight] */
function toMin(t, midnight = false) {
  const [h, m] = t.split(':').map(Number)
  const v = /** @type {number} */ (h) * 60 + /** @type {number} */ (m)
  return midnight || /** @type {number} */ (h) < 3 ? v + 1440 : v
}

/** 停留所名 → 乗り換えられる駅の名前（「江北駅前」のようなライナー単独駅や、駅でない停留所は null） @param {string} raw */
function hubOf(raw) {
  const n = clean(raw)
  if (!n.includes('駅')) return null
  const base = n.replace(/駅.*$/, '')
  if (LINER_ONLY.has(base)) return null
  return `${base}駅`
}

/** 乗り換えられる駅の名前だけを残す @param {string[]} names */
function hubsOf(names) {
  /** @type {string[]} */
  const out = []
  for (const raw of names) {
    const label = hubOf(raw)
    if (label && !out.includes(label)) out.push(label)
  }
  return out
}

/** 中央値（分・整数） @param {number[]} xs */
function median(xs) {
  const v = [...xs].sort((a, b) => a - b)
  return v[Math.floor(v.length / 2)]
}

/**
 * 1 便ぶんの停車列から、乗り場 → 各乗り換え駅の所要分を samples に足す
 * @param {{ name: string, min: number | null }[]} stops 乗り場から先の停車（先頭が乗り場）
 * @param {Record<string, number[]>} samples
 */
function addRideSamples(stops, samples) {
  const start = stops[0]?.min
  if (start == null) return
  const seen = new Set()
  for (const s of stops.slice(1)) {
    const hub = hubOf(s.name)
    if (!hub || seen.has(hub) || s.min == null) continue
    seen.add(hub) // 同じ駅の停留所が続くときは最初（近い方）だけ
    if (s.min >= start) (samples[hub] ??= []).push(s.min - start)
  }
}

/** @param {string} title */
function dayTypeOfTitle(title) {
  if (/土曜|Saturday/.test(title)) return 'saturday'
  if (/休日|Holiday/.test(title)) return 'holiday'
  if (/平日|Weekday/.test(title)) return 'weekday'
  return undefined
}

/**
 * @typedef {{ id: string, mode: 'bus'|'tram', operator: string, route: string, dest: string, hubs: string[],
 *   stop: string, walkM: number, pole: string, pats?: { pat: string, idx: number }[],
 *   dep: { weekday: number[], saturday: number[], holiday: number[] },
 *   ride: Record<string, number>, samples?: Record<string, number[]> }} Option
 */

const emptyDep = () => ({ weekday: /** @type {number[]} */ ([]), saturday: /** @type {number[]} */ ([]), holiday: /** @type {number[]} */ ([]) })

// ---------------------------------------------------------------------------
console.log('[data] ライナーの駅')
const railway = (await get(PUB, `odpt:Railway?owl:sameAs=${RAILWAY}`))[0]
const stationRows = await get(PUB, `odpt:Station?odpt:railway=${RAILWAY}`)
const stationById = Object.fromEntries(stationRows.map((s) => [s['owl:sameAs'], s]))
/** @type {{ code: string, name: string, lat: number, lon: number, options: Option[] }[]} */
const stations = railway['odpt:stationOrder'].map((/** @type {any} */ o) => {
  const s = stationById[o['odpt:station']]
  return { code: s['odpt:stationCode'], name: s['dc:title'], lat: s['geo:lat'], lon: s['geo:long'], options: [] }
})
if (stations.length !== 13) throw new Error(`駅数が想定と違う: ${stations.length}`)

// ---------------------------------------------------------------------------
console.log('[data] 都営バス')
const [toeiPoles, toeiPatterns, toeiCalendars] = await Promise.all([
  get(PUB, 'odpt:BusstopPole?odpt:operator=odpt.Operator:Toei'),
  get(PUB, 'odpt:BusroutePattern?odpt:operator=odpt.Operator:Toei'),
  get(PUB, 'odpt:Calendar?odpt:operator=odpt.Operator:Toei'),
])
const toeiPoleName = Object.fromEntries(toeiPoles.map((p) => [p['owl:sameAs'], p['dc:title']]))
const toeiPattern = Object.fromEntries(toeiPatterns.map((p) => [p['owl:sameAs'], p]))
const calType = Object.fromEntries(toeiCalendars.map((c) => [c['owl:sameAs'], dayTypeOfTitle(c['dc:title'] ?? '')]))

// 運行日の種別（平日/土曜/休日）。都営バスのカレンダーが日付の一覧を持っているので、それを正とする
/** @type {Record<string, string>} */
const dayTypes = {}
for (const c of toeiCalendars) {
  const type = dayTypeOfTitle(c['dc:title'] ?? '')
  if (!type) continue
  for (const d of c['odpt:day'] ?? []) dayTypes[d] ??= type
}

/** @type {Record<string, string[]>} リアルタイム位置から「いくつ前の停留所か」を出すための系統ごとの停留所順 */
const patterns = {}

for (const st of stations) {
  const near = toeiPoles
    .filter((p) => p['geo:lat'] != null)
    .map((p) => ({ p, m: distM(st.lat, st.lon, p['geo:lat'], p['geo:long']) }))
    .filter((x) => x.m <= WALK_LIMIT_M)
  for (const { p, m } of near) {
    const poleId = p['owl:sameAs']
    const tts = await get(PUB, `odpt:BusstopPoleTimetable?odpt:busstopPole=${poleId}`)
    /** @type {Map<string, Option>} */
    const byPattern = new Map()
    for (const tt of tts) {
      const type = calType[tt['odpt:calendar']]
      if (!type) continue
      for (const o of tt['odpt:busstopPoleTimetableObject']) {
        const patId = o['odpt:busroutePattern']
        const pat = toeiPattern[patId]
        if (!pat) continue
        const order = pat['odpt:busstopPoleOrder'].map((/** @type {any} */ x) => x['odpt:busstopPole'])
        const idx = order.indexOf(poleId)
        if (idx < 0 || idx >= order.length - 1) continue // 終点は乗れない
        let opt = byPattern.get(patId)
        if (!opt) {
          opt = {
            id: `${poleId.split(':')[1]}|${patId.split(':')[1]}`,
            mode: 'bus',
            operator: '都営バス',
            route: clean(pat['dc:title'].split(' ')[0]),
            dest: clean(o['odpt:destinationSign'] ?? toeiPoleName[order.at(-1)] ?? ''),
            hubs: hubsOf(order.slice(idx + 1).map((/** @type {string} */ id) => toeiPoleName[id] ?? '')),
            stop: clean(p['dc:title']),
            walkM: m,
            pole: poleId,
            pats: [{ pat: patId, idx }],
            dep: emptyDep(),
            ride: {},
          }
          byPattern.set(patId, opt)
          patterns[patId] = order
        }
        opt.dep[/** @type {'weekday'} */ (type)].push(toMin(o['odpt:departureTime'], o['odpt:isMidnight']))
      }
    }
    st.options.push(...byPattern.values())
  }
}

// ---------------------------------------------------------------------------
console.log('[data] 都電荒川線')
const TRAM_HUBS = {
  'odpt.RailDirection:Toei.Minowabashi': { dest: '三ノ輪橋', hubs: ['町屋駅', '三ノ輪橋'] },
  'odpt.RailDirection:Toei.Waseda': { dest: '早稲田', hubs: ['王子駅', '大塚駅'] },
}
const tramStations = await get(PUB, 'odpt:Station?odpt:railway=odpt.Railway:Toei.Arakawa')
for (const st of stations) {
  for (const ts of tramStations) {
    if (ts['geo:lat'] == null) continue
    const m = distM(st.lat, st.lon, ts['geo:lat'], ts['geo:long'])
    if (m > WALK_LIMIT_M) continue
    const tts = await get(PUB, `odpt:StationTimetable?odpt:station=${ts['owl:sameAs']}`)
    /** @type {Map<string, Option>} */
    const byDir = new Map()
    for (const tt of tts) {
      const dir = /** @type {keyof typeof TRAM_HUBS} */ (tt['odpt:railDirection'])
      const type = dayTypeOfTitle(tt['odpt:calendar'])
      if (!TRAM_HUBS[dir] || !type) continue
      let opt = byDir.get(dir)
      if (!opt) {
        opt = {
          id: `${ts['owl:sameAs'].split(':')[1]}|${dir.split(':')[1]}`,
          mode: 'tram',
          operator: '都電荒川線',
          route: '都電',
          dest: TRAM_HUBS[dir].dest,
          hubs: TRAM_HUBS[dir].hubs,
          stop: `${ts['dc:title']}停留場`,
          walkM: m,
          pole: ts['owl:sameAs'],
          dep: emptyDep(),
          ride: {},
          samples: {},
        }
        byDir.set(dir, opt)
      }
      for (const o of tt['odpt:stationTimetableObject']) {
        opt.dep[/** @type {'weekday'} */ (type)].push(toMin(o['odpt:departureTime']))
      }
    }
    st.options.push(...byDir.values())
  }
}
{
  const tramName = Object.fromEntries(tramStations.map((t) => [t['owl:sameAs'], t['dc:title']]))
  const tramTrips = await get(PUB, 'odpt:TrainTimetable?odpt:railway=odpt.Railway:Toei.Arakawa&odpt:calendar=odpt.Calendar:Weekday')
  for (const o of stations.flatMap((s) => s.options).filter((x) => x.mode === 'tram')) {
    for (const trip of tramTrips) {
      const objs = trip['odpt:trainTimetableObject']
      const at = objs.findIndex((/** @type {any} */ x) => (x['odpt:departureStation'] ?? x['odpt:arrivalStation']) === o.pole)
      if (at < 0) continue
      const stops = objs.slice(at).map((/** @type {any} */ x) => {
        const id = x['odpt:arrivalStation'] ?? x['odpt:departureStation']
        const t = x['odpt:arrivalTime'] ?? x['odpt:departureTime']
        // 電停名は「町屋駅前」「三ノ輪橋」。三ノ輪橋は駅名ではないので、そのまま乗り換え駅として扱う
        const name = String(tramName[id] ?? '')
        return { name: name === '三ノ輪橋' ? '三ノ輪橋駅' : name, min: t ? toMin(t) : null }
      })
      // 三ノ輪橋は「三ノ輪橋駅」ではなく「三ノ輪橋」として hubs に載せているので名前を戻す
      const tmp = /** @type {Record<string, number[]>} */ ({})
      addRideSamples(stops, tmp)
      for (const [k, v] of Object.entries(tmp)) ((o.samples ??= {})[k === '三ノ輪橋駅' ? '三ノ輪橋' : k] ??= []).push(...v)
    }
  }
}

// ---------------------------------------------------------------------------
if (hasToken) {
  console.log('[data] 国際興業バス（チャレンジ用 API）')
  const kkPatterns = await get(CH, 'odpt:BusroutePattern?odpt:operator=odpt.Operator:KokusaiKogyoBus', true)
  /** @type {Map<string, any[]>} */
  const tripsByPattern = new Map()
  for (const st of stations) {
    const near = await get(CH, `places/odpt:BusstopPole?lon=${st.lon}&lat=${st.lat}&radius=${WALK_LIMIT_M}`, true)
    for (const p of near) {
      if (!String(p['odpt:operator']).includes('KokusaiKogyoBus')) continue // 文字列のことも配列のこともある
      const poleId = p['owl:sameAs']
      const m = distM(st.lat, st.lon, p['geo:lat'], p['geo:long'])
      if (m > WALK_LIMIT_M) continue
      for (const pat of kkPatterns) {
        const order = pat['odpt:busstopPoleOrder'].map((/** @type {any} */ x) => x['odpt:busstopPole'])
        const idx = order.indexOf(poleId)
        if (idx < 0 || idx >= order.length - 1) continue
        const patId = pat['owl:sameAs']
        let trips = tripsByPattern.get(patId)
        if (!trips) {
          trips = await get(CH, `odpt:BusTimetable?odpt:busroutePattern=${patId}`, true)
          if (trips.length >= 1000) console.warn(`  ! ${patId} が 1000 件上限に達した。便が欠けている可能性がある`)
          tripsByPattern.set(patId, trips)
        }
        /** @type {Option | undefined} */
        let opt
        for (const trip of trips) {
          const type = dayTypeOfTitle(trip['odpt:calendar'])
          if (!type) continue
          const objs = trip['odpt:busTimetableObject']
          const at = objs.findIndex((/** @type {any} */ o) => o['odpt:busstopPole'] === poleId)
          if (at < 0 || at >= objs.length - 1) continue
          const o = objs[at]
          if (o['odpt:canGetOn'] === false || !o['odpt:departureTime']) continue
          const downstream = objs.slice(at + 1).map((/** @type {any} */ x) => String(x['odpt:note'] ?? '').split(':')[0])
          if (!opt) {
            opt = {
              id: `${poleId.split(':')[1]}|${patId.split(':')[1]}`,
              mode: 'bus',
              operator: '国際興業バス',
              route: clean(pat['dc:title']),
              dest: clean(downstream.at(-1) ?? ''),
              hubs: hubsOf(downstream),
              stop: clean(p['dc:title']),
              walkM: m,
              pole: poleId,
              dep: emptyDep(),
              ride: {},
              samples: {},
            }
          }
          addRideSamples(
            objs.slice(at).map((/** @type {any} */ x) => ({
              name: String(x['odpt:note'] ?? '').split(':')[0],
              min: x['odpt:arrivalTime'] || x['odpt:departureTime'] ? toMin(x['odpt:arrivalTime'] || x['odpt:departureTime'], x['odpt:isMidnight']) : null,
            })),
            /** @type {Record<string, number[]>} */ (opt.samples),
          )
          opt.dep[/** @type {'weekday'} */ (type)].push(toMin(o['odpt:departureTime'], o['odpt:isMidnight']))
        }
        if (opt && !st.options.some((x) => x.id === /** @type {Option} */ (opt).id)) st.options.push(opt)
      }
    }
  }
} else {
  console.warn('[data] ODPT_CHALLENGE_TOKEN が無いので国際興業バスを省く（北側の駅の逃げ道が欠ける）')
}

// ---------------------------------------------------------------------------
console.log('[data] 都営バスの所要時間（系統パターンごとの便の時刻表）')
/** @type {Map<string, any[]>} */
const toeiTrips = new Map()
for (const o of stations.flatMap((s) => s.options).filter((x) => x.operator === '都営バス')) {
  o.samples = {}
  for (const { pat } of o.pats ?? []) {
    let trips = toeiTrips.get(pat)
    if (!trips) {
      trips = await get(PUB, `odpt:BusTimetable?odpt:busroutePattern=${pat}`)
      toeiTrips.set(pat, trips)
    }
    for (const trip of trips) {
      const objs = trip['odpt:busTimetableObject']
      const at = objs.findIndex((/** @type {any} */ x) => x['odpt:busstopPole'] === o.pole)
      if (at < 0) continue
      addRideSamples(
        objs.slice(at).map((/** @type {any} */ x) => {
          const t = x['odpt:arrivalTime'] || x['odpt:departureTime']
          return { name: toeiPoleName[x['odpt:busstopPole']] ?? '', min: t ? toMin(t, x['odpt:isMidnight']) : null }
        }),
        o.samples,
      )
    }
  }
}

// ---------------------------------------------------------------------------
console.log('[data] ライナーの時刻表')
const stationIndex = Object.fromEntries(railway['odpt:stationOrder'].map((/** @type {any} */ o, /** @type {number} */ i) => [o['odpt:station'], i]))
/** @param {any[]} rows */
function linerTrains(rows) {
  return rows
    .map((r) => {
      /** @type {(number|null)[]} */
      const a = Array(13).fill(null)
      /** @type {(number|null)[]} */
      const d = Array(13).fill(null)
      for (const x of r['odpt:trainTimetableObject']) {
        if (x['odpt:arrivalStation'] && x['odpt:arrivalTime']) a[stationIndex[x['odpt:arrivalStation']]] = toMin(x['odpt:arrivalTime'])
        if (x['odpt:departureStation'] && x['odpt:departureTime']) d[stationIndex[x['odpt:departureStation']]] = toMin(x['odpt:departureTime'])
      }
      return { n: String(r['odpt:trainNumber'] ?? ''), a, d }
    })
    .sort((x, y) => Math.min(...x.d.filter((v) => v != null)) - Math.min(...y.d.filter((v) => v != null)))
}
const liner = {
  weekday: linerTrains(await get(PUB, `odpt:TrainTimetable?odpt:railway=${RAILWAY}&odpt:calendar=odpt.Calendar:Weekday`)),
  saturdayHoliday: linerTrains(await get(PUB, `odpt:TrainTimetable?odpt:railway=${RAILWAY}&odpt:calendar=odpt.Calendar:SaturdayHoliday`)),
}
if (liner.weekday.length < 100 || liner.saturdayHoliday.length < 100) throw new Error('ライナーの時刻表が少なすぎる')

// ---------------------------------------------------------------------------
// 仕上げ: 同じ系統・同じ行先は、いちばん近い停留所 1 つにまとめる。
// 同じ行先でも経路違いでパターンが分かれているので、同じ停留所のものは時刻を合算する（落とすと便が消える）
const DAYS = /** @type {const} */ (['weekday', 'saturday', 'holiday'])
for (const st of stations) {
  /** @type {Map<string, Option>} */
  const best = new Map()
  for (const o of st.options.sort((a, b) => a.walkM - b.walkM)) {
    if (DAYS.every((k) => o.dep[k].length === 0)) continue
    const key = `${o.operator}|${o.route}|${o.dest}`
    const kept = best.get(key)
    if (!kept) {
      best.set(key, o)
    } else if (kept.pole === o.pole) {
      for (const k of DAYS) kept.dep[k].push(...o.dep[k])
      for (const h of o.hubs) if (!kept.hubs.includes(h)) kept.hubs.push(h)
      if (o.pats) (kept.pats ??= []).push(...o.pats)
      for (const [k, v] of Object.entries(o.samples ?? {})) ((kept.samples ??= {})[k] ??= []).push(...v)
    }
  }
  st.options = [...best.values()]
  for (const o of st.options) {
    for (const k of DAYS) o.dep[k] = [...new Set(o.dep[k])].sort((a, b) => a - b)
    o.ride = {}
    for (const h of o.hubs) {
      const v = o.samples?.[h]
      if (v && v.length > 0) o.ride[h] = /** @type {number} */ (median(v))
    }
    delete o.samples
  }
}
const usedPatterns = new Set(stations.flatMap((s) => s.options.flatMap((o) => (o.pats ?? []).map((x) => x.pat))))
for (const k of Object.keys(patterns)) if (!usedPatterns.has(k)) delete patterns[k]

const out = {
  generatedAt: new Date().toISOString(),
  includesChallengeData: hasToken,
  dayTypes,
  patterns,
  stations,
  liner,
}
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, JSON.stringify(out))

const noRide = stations.flatMap((s) => s.options.flatMap((o) => o.hubs.filter((h) => o.ride[h] === undefined).map((h) => `${s.name}:${o.route}→${h}`)))
if (noRide.length > 0) console.warn(`  所要時間が出せなかった組 ${noRide.length}: ${noRide.slice(0, 8).join(' / ')}`)
console.log(`  ライナー: 平日 ${liner.weekday.length} 本 / 土休日 ${liner.saturdayHoliday.length} 本`)
console.log(`\n[data] ${outPath} (${(JSON.stringify(out).length / 1024).toFixed(0)} KB)`)
for (const st of stations) {
  const wk = st.options.reduce((n, o) => n + o.dep.weekday.length, 0)
  const hol = st.options.reduce((n, o) => n + o.dep.holiday.length, 0)
  const hubs = [...new Set(st.options.flatMap((o) => o.hubs))].slice(0, 6).join('・')
  console.log(`  ${st.code} ${st.name.padEnd(8, '　')} 選択肢 ${String(st.options.length).padStart(2)}  平日 ${String(wk).padStart(4)} 便 / 休日 ${String(hol).padStart(4)} 便  → ${hubs || '（乗り換え駅なし）'}`)
}

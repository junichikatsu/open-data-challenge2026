import { readConfig } from '../config'
import { log } from '../log'
import type { Forecast, WindObservation } from './status'

/**
 * 外部のリアルタイム情報。すべて「取れなければ null」で返し、画面を止めない。
 *
 * - 関数のインスタンス内に短時間キャッシュする（公開 API は連続アクセスで 429 を返す）
 * - 取得に失敗したら、直前に取れた値をそのまま返す（古くても無いよりよい）
 * - MOCK_MODE では外部に出ない（分岐はこのファイルの入口 1 箇所）
 */

const ODPT_PUBLIC = 'https://api-public.odpt.org/api/v4'
const ODPT_KEYED = 'https://api.odpt.org/api/v4'
const JMA = 'https://www.jma.go.jp/bosai'
const LINER = 'odpt.Railway:Toei.NipporiToneri'
const FETCH_TIMEOUT_MS = 8000

/** 沿線に近いアメダス（風を観測している地点） */
const WIND_STATIONS = [
  { id: '44132', name: '東京' },
  { id: '44071', name: '練馬' },
  { id: '43241', name: '越谷' },
] as const
const FORECAST_AREA = '130010' // 東京地方

interface Entry<T> {
  at: number
  value: T | null
  pending?: Promise<T | null>
}
const cache = new Map<string, Entry<unknown>>()

export function clearLiveCache(): void {
  cache.clear()
}

async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T | null> {
  if (readConfig().mockMode) return null
  const hit = cache.get(key) as Entry<T> | undefined
  if (hit && Date.now() - hit.at < ttlMs) return hit.value
  if (hit?.pending) return hit.pending
  const pending = load()
    .then((value) => {
      cache.set(key, { at: Date.now(), value })
      return value
    })
    .catch((err: unknown) => {
      log.warn('live fetch failed', { key, message: err instanceof Error ? err.message : String(err) })
      // 失敗も TTL の 1/4 だけ覚えて、落ちている相手を叩き続けない
      cache.set(key, { at: Date.now() - ttlMs * 0.75, value: hit?.value ?? null })
      return hit?.value ?? null
    })
  cache.set(key, { at: hit?.at ?? 0, value: hit?.value ?? null, pending })
  return pending
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

/**
 * ODPT_TOKEN があればキー付きの API を使う。無ければキー不要の公開 API（都交通局のデータはどちらでも取れる）。
 * トークンが弾かれたら（401 / 403）公開 API に切り替える。トークンの期限切れや入れ間違いで画面を止めない。
 */
let keyRejected = false

async function odptGet(path: string): Promise<unknown> {
  const token = readConfig().odptToken
  if (token && !keyRejected) {
    const url = `${ODPT_KEYED}/${path}${path.includes('?') ? '&' : '?'}acl:consumerKey=${encodeURIComponent(token)}`
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (res.ok) return res.json()
    if (res.status !== 401 && res.status !== 403) throw new Error(`HTTP ${res.status}`)
    keyRejected = true
    log.warn('ODPT_TOKEN was rejected; falling back to the public API', { status: res.status })
  }
  return getJson(`${ODPT_PUBLIC}/${path}`)
}

export interface LinerInfo {
  text: string
  updatedAt: string
}

export function fetchLinerInfo(): Promise<LinerInfo | null> {
  return cached('liner', 60_000, async () => {
    const rows = (await odptGet(`odpt:TrainInformation?odpt:railway=${LINER}`)) as Record<string, unknown>[]
    const row = rows[0]
    if (!row) throw new Error('no TrainInformation')
    const text = (row['odpt:trainInformationText'] as { ja?: string } | undefined)?.ja ?? ''
    return { text, updatedAt: String(row['dc:date'] ?? '') }
  })
}

/** 走行中の都営バス。系統パターンごとに「直前に通過した停留所」の一覧 */
export type BusPositions = Record<string, string[]>

export function fetchToeiBuses(patternIds: ReadonlySet<string>): Promise<BusPositions | null> {
  return cached('buses', 30_000, async () => {
    const rows = (await odptGet('odpt:Bus?odpt:operator=odpt.Operator:Toei')) as Record<string, unknown>[]
    const out: BusPositions = {}
    for (const r of rows) {
      const pat = r['odpt:busroutePattern']
      const from = r['odpt:fromBusstopPole']
      if (typeof pat !== 'string' || typeof from !== 'string' || !patternIds.has(pat)) continue
      ;(out[pat] ??= []).push(from)
    }
    return out
  })
}

export function fetchWind(): Promise<WindObservation | null> {
  return cached('wind', 5 * 60_000, async () => {
    const res = await fetch(`${JMA}/amedas/data/latest_time.txt`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const observedAt = (await res.text()).trim()
    // 2026-12-05T10:50:00+09:00 → 20261205105000
    const stamp = observedAt.slice(0, 19).replace(/[-:T]/g, '')
    const map = (await getJson(`${JMA}/amedas/data/map/${stamp}.json`)) as Record<string, { wind?: [number, number] }>
    const stations = WIND_STATIONS.flatMap((s) => {
      const ms = map[s.id]?.wind?.[0]
      return typeof ms === 'number' ? [{ name: s.name, ms }] : []
    })
    const top = [...stations].sort((a, b) => b.ms - a.ms)[0]
    if (!top) throw new Error('no wind observation')
    return { maxMs: top.ms, at: top.name, observedAt, stations }
  })
}

export function fetchForecast(): Promise<Forecast | null> {
  return cached('forecast', 30 * 60_000, async () => {
    const json = (await getJson(`${JMA}/forecast/data/forecast/130000.json`)) as {
      timeSeries: { areas: { area: { code: string }; winds?: string[]; weathers?: string[] }[] }[]
    }[]
    const area = json[0]?.timeSeries[0]?.areas.find((a) => a.area.code === FORECAST_AREA)
    const today = area?.winds?.[0]
    if (!area || today === undefined) throw new Error('no forecast')
    const tidy = (s: string): string => s.replace(/\s+/g, ' ').trim()
    return {
      today: tidy(today),
      tomorrow: area.winds?.[1] === undefined ? null : tidy(area.winds[1]),
      weatherToday: tidy(area.weathers?.[0] ?? ''),
    }
  })
}

import type { DayType, EscapeData } from './data'
import { nextRuns } from './liner'
import type { LinerRunView } from './liner'
import { clock } from './time'

/**
 * 行き先から探す。純関数。
 *
 * 出発駅の近くだけでなく、歩いて行ける範囲の別の駅ののりばも候補にする
 * （ライナー単独駅には逃げ道の無い駅が多く、隣の駅まで歩くのが現実的な答えになるため）。
 * 「到着の目安」= 歩く時間を足したうえで乗れる最初の便 + その系統の所要時間（時刻表の中央値）。
 */

/** 直線距離からの概算。信号・回り道を見込んで遅めにする */
export const WALK_M_PER_MIN = 70
/** 隣の駅まで歩く候補にする上限（直線距離） */
export const MAX_WALK_TO_STATION_M = 2500
const MAX_ROUTES = 6

/** ライナーの駅で、そのまま行き先になれるもの（ライナーで直接行ける乗り換え駅） */
const LINER_HUBS: Record<string, number> = { 日暮里駅: 0, 西日暮里駅: 1 }

export interface Destination {
  name: string
  /** この行き先へ行ける便のある駅の数 */
  stations: number
  byLiner: boolean
}

export interface TripRoute {
  stationCode: string
  stationName: string
  /** 出発駅からその駅まで（直線）。同じ駅なら 0 */
  walkToStationM: number
  /** 出発駅からのりばまで歩く分（概算） */
  walkMin: number
  mode: 'bus' | 'tram'
  operator: string
  route: string
  dest: string
  stop: string
  depTime: string
  arrTime: string
  /** 今から到着まで（分） */
  totalMin: number
  rideMin: number
  /** その後の便（発車時刻） */
  later: string[]
}

export interface TripPlan {
  to: string
  from: { code: string; name: string }
  liner: (LinerRunView & { suspended: boolean }) | null
  routes: TripRoute[]
}

function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = (x: number): number => (x * Math.PI) / 180
  const h =
    Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2
  return Math.round(12_742_000 * Math.asin(Math.sqrt(h)))
}

export function destinations(data: EscapeData): Destination[] {
  const count = new Map<string, Set<string>>()
  for (const s of data.stations) {
    for (const o of s.options) {
      for (const h of o.hubs) {
        if (o.ride[h] === undefined) continue
        let set = count.get(h)
        if (!set) count.set(h, (set = new Set()))
        set.add(s.code)
      }
    }
  }
  const out: Destination[] = [...count.entries()].map(([name, set]) => ({
    name,
    stations: set.size,
    byLiner: name in LINER_HUBS,
  }))
  for (const name of Object.keys(LINER_HUBS)) {
    if (!out.some((d) => d.name === name)) out.push({ name, stations: 0, byLiner: true })
  }
  // ライナーで行ける駅を先に、あとは行ける駅の多い順
  return out.sort((a, b) => Number(b.byLiner) - Number(a.byLiner) || b.stations - a.stations || a.name.localeCompare(b.name, 'ja'))
}

export function planTrip(
  data: EscapeData,
  fromCode: string,
  to: string,
  dayType: DayType,
  nowMin: number,
  linerSuspended: boolean,
): TripPlan | null {
  const fromIdx = data.stations.findIndex((s) => s.code === fromCode)
  const from = data.stations[fromIdx]
  if (!from) return null

  let liner: TripPlan['liner'] = null
  const linerTo = LINER_HUBS[to]
  if (linerTo !== undefined && linerTo !== fromIdx) {
    const run = nextRuns(data, dayType, fromIdx, linerTo, nowMin, 1)[0]
    if (run) liner = { ...run, suspended: linerSuspended }
  }

  const best = new Map<string, TripRoute>()
  for (const s of data.stations) {
    const walkToStationM = s.code === from.code ? 0 : distM(from, s)
    if (walkToStationM > MAX_WALK_TO_STATION_M) continue
    for (const o of s.options) {
      const ride = o.ride[to]
      if (ride === undefined) continue
      const walkMin = Math.max(1, Math.ceil((walkToStationM + o.walkM) / WALK_M_PER_MIN))
      const deps = o.dep[dayType].filter((t) => t >= nowMin + walkMin)
      const dep = deps[0]
      if (dep === undefined) continue
      const route: TripRoute = {
        stationCode: s.code,
        stationName: s.name,
        walkToStationM,
        walkMin,
        mode: o.mode,
        operator: o.operator,
        route: o.route,
        dest: o.dest,
        stop: o.stop,
        depTime: clock(dep),
        arrTime: clock(dep + ride),
        totalMin: dep + ride - nowMin,
        rideMin: ride,
        later: deps.slice(1, 3).map(clock),
      }
      // 同じ系統・同じ行先は、いちばん早く着くのりばだけ残す
      const key = `${o.operator}|${o.route}|${o.dest}`
      const kept = best.get(key)
      if (!kept || route.totalMin < kept.totalMin) best.set(key, route)
    }
  }
  const routes = [...best.values()]
    .sort((a, b) => a.totalMin - b.totalMin || a.walkMin - b.walkMin)
    .slice(0, MAX_ROUTES)

  return { to, from: { code: from.code, name: from.name }, liner, routes }
}

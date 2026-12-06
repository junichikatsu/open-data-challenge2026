import type { DayType, EscapeOption, EscapeStation } from './data'
import { clock } from './time'

/** データストアにも外部 API にも触らない純関数だけを置く。ここがアプリの中身 */

export interface NextDeparture {
  time: string
  inMin: number
}

export interface OptionView {
  id: string
  mode: 'bus' | 'tram'
  operator: string
  route: string
  dest: string
  hubs: string[]
  stop: string
  walkM: number
  next: NextDeparture[]
  /** このあと今日中に出る便の数 */
  remainingToday: number
  /** 今日の運行があるか（平日のみ運行の系統を休日に見分ける） */
  runsToday: boolean
  live: { stopsAway: number } | null
}

export type EscapeLevel = 'none' | 'few' | 'ok'

export interface StationSummary {
  code: string
  name: string
  lat: number
  lon: number
  /** 乗り換え駅へ行ける便が、今から 60 分以内に何本あるか */
  next60: number
  /** 乗り換え駅へ行ける次の便まで何分か。今日もう無ければ null */
  nextInMin: number | null
  level: EscapeLevel
}

export const OVERVIEW_WINDOW_MIN = 60
/** 60 分に 4 本（15 分に 1 本）あれば「逃げ道あり」。それ未満は「少ない」 */
export const OK_THRESHOLD = 4

export function nextDepartures(option: EscapeOption, dayType: DayType, nowMin: number, count: number): NextDeparture[] {
  return option.dep[dayType]
    .filter((t) => t >= nowMin)
    .slice(0, count)
    .map((t) => ({ time: clock(t), inMin: t - nowMin }))
}

export function viewOption(option: EscapeOption, dayType: DayType, nowMin: number, count: number): OptionView {
  const today = option.dep[dayType]
  return {
    id: option.id,
    mode: option.mode,
    operator: option.operator,
    route: option.route,
    dest: option.dest,
    hubs: option.hubs,
    stop: option.stop,
    walkM: option.walkM,
    next: nextDepartures(option, dayType, nowMin, count),
    remainingToday: today.filter((t) => t >= nowMin).length,
    runsToday: today.length > 0,
    live: null,
  }
}

/** 乗り換え駅へ行ける便を先に、その中では次の便が早い順に並べる */
export function sortOptions(views: OptionView[]): OptionView[] {
  const rank = (v: OptionView): number => (v.hubs.length > 0 ? 0 : 1)
  const wait = (v: OptionView): number => v.next[0]?.inMin ?? Number.POSITIVE_INFINITY
  return [...views].sort((a, b) => rank(a) - rank(b) || wait(a) - wait(b) || a.walkM - b.walkM)
}

export function summarize(station: EscapeStation, dayType: DayType, nowMin: number): StationSummary {
  const times = station.options
    .filter((o) => o.hubs.length > 0)
    .flatMap((o) => o.dep[dayType])
    .filter((t) => t >= nowMin)
    .sort((a, b) => a - b)
  const next60 = times.filter((t) => t < nowMin + OVERVIEW_WINDOW_MIN).length
  const first = times[0]
  return {
    code: station.code,
    name: station.name,
    lat: station.lat,
    lon: station.lon,
    next60,
    nextInMin: first === undefined ? null : first - nowMin,
    level: next60 === 0 ? 'none' : next60 < OK_THRESHOLD ? 'few' : 'ok',
  }
}

import type { DayType, EscapeData } from './data'

/**
 * 運行日の計算。Lambda は UTC で動くので、必ず JST に直してから扱う。
 * 0〜2 時台は前日の運行日の続き（24 時台・25 時台）として扱う。
 */

const JST_OFFSET_MS = 9 * 60 * 60 * 1000
const DAY_ROLLOVER_HOUR = 3

export interface ServiceTime {
  /** 運行日 YYYY-MM-DD */
  date: string
  /** 運行日の 0 時からの分（0〜2 時台は 1440 以上） */
  minutes: number
  dayType: DayType
}

export function serviceTime(now: Date, dayTypes: EscapeData['dayTypes']): ServiceTime {
  const jst = new Date(now.getTime() + JST_OFFSET_MS)
  let minutes = jst.getUTCHours() * 60 + jst.getUTCMinutes()
  let day = jst
  if (jst.getUTCHours() < DAY_ROLLOVER_HOUR) {
    minutes += 1440
    day = new Date(jst.getTime() - 24 * 60 * 60 * 1000)
  }
  const date = day.toISOString().slice(0, 10)
  return { date, minutes, dayType: dayTypeOf(date, day.getUTCDay(), dayTypes) }
}

/** 事業者のカレンダーを正とし、載っていない日付だけ曜日で決める（祝日は拾えない） */
function dayTypeOf(date: string, weekday: number, dayTypes: EscapeData['dayTypes']): DayType {
  const known = dayTypes[date]
  if (known === 'weekday' || known === 'saturday' || known === 'holiday') return known
  if (weekday === 0) return 'holiday'
  if (weekday === 6) return 'saturday'
  return 'weekday'
}

/** 分 → "HH:MM"（24 時以降は 0 時台として表示する） */
export function clock(minutes: number): string {
  const m = ((minutes % 1440) + 1440) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

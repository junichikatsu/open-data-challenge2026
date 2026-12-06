/**
 * ライナーの運行状況と、止まりやすさの目安。純関数。
 *
 * 風の目安（WATCH_WIND_MS）はこのアプリが決めた注意喚起の線で、交通局の運転規制値ではない。
 * 規制値を公式資料で確認できたら差し替える。
 */

export type StatusLevel = 'normal' | 'watch' | 'delay' | 'stopped'

export const WATCH_WIND_MS = 10

export interface WindObservation {
  maxMs: number
  at: string
  observedAt: string
  stations: { name: string; ms: number }[]
}

export interface Forecast {
  today: string
  tomorrow: string | null
  weatherToday: string
}

export function classifyTrainInfo(text: string | null): 'normal' | 'delay' | 'stopped' | 'unknown' {
  if (text === null) return 'unknown'
  if (/見合わせ|運休|運転を中止|運転中止/.test(text)) return 'stopped'
  if (/遅延はありません|平常/.test(text)) return 'normal'
  if (/遅れ|遅延|ダイヤが乱れ|間隔/.test(text)) return 'delay'
  return 'normal'
}

export function weatherReasons(wind: WindObservation | null, forecast: Forecast | null): string[] {
  const reasons: string[] = []
  if (wind && wind.maxMs >= WATCH_WIND_MS) reasons.push(`${wind.at}で風速 ${wind.maxMs.toFixed(1)} m/s を観測`)
  if (forecast && /強く|暴風/.test(forecast.today)) reasons.push(`予報: ${forecast.today}`)
  if (forecast && /雪/.test(forecast.weatherToday)) reasons.push(`予報: ${forecast.weatherToday}`)
  return reasons
}

export function decideLevel(info: ReturnType<typeof classifyTrainInfo>, reasons: string[]): StatusLevel {
  if (info === 'stopped') return 'stopped'
  if (info === 'delay') return 'delay'
  return reasons.length > 0 ? 'watch' : 'normal'
}

export const HEADLINES: Record<StatusLevel, string> = {
  normal: '平常どおり運転しています',
  watch: '風や雪で止まるおそれがあります',
  delay: '遅れが出ています',
  stopped: '運転を見合わせています',
}

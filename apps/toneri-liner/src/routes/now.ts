import type { Context } from 'hono'
import { z } from 'zod'
import { readConfig } from '../config'
import { AppError, notFound } from '../errors'
import { getEscapeData } from '../escape/data'
import type { EscapeData, EscapeStation } from '../escape/data'
import { fetchForecast, fetchLinerInfo, fetchToeiBuses, fetchWind } from '../escape/live'
import type { BusPositions } from '../escape/live'
import { sortOptions, summarize, viewOption } from '../escape/next'
import type { OptionView } from '../escape/next'
import { classifyTrainInfo, decideLevel, HEADLINES, weatherReasons } from '../escape/status'
import type { StatusLevel } from '../escape/status'
import { serviceTime } from '../escape/time'
import { destinations, planTrip } from '../escape/trip'

/**
 * GET /v1/now?station=NT-08&to=池袋駅&demo=stopped
 *
 * 画面が必要とするものを 1 回で返す（運行状況・全駅の逃げ道の濃さ・選んだ駅の次の便）。
 * 画面はこれを定期的に叩くだけにして、関数の呼び出し回数を抑える。
 */

const querySchema = z.object({
  station: z
    .string()
    .regex(/^NT-\d{2}$/)
    .optional(),
  // 行き先（乗り換え駅の名前。例: 池袋駅）。station と組で使う
  to: z.string().min(1).max(40).optional(),
  // 止まった日を待たずに画面を確かめるための訓練表示。本物の運行情報は変えない
  demo: z.enum(['stopped', 'watch']).optional(),
})

function attachLive(views: OptionView[], station: EscapeStation, data: EscapeData, buses: BusPositions | null): void {
  if (!buses) return
  for (const v of views) {
    const opt = station.options.find((o) => o.id === v.id)
    const gaps = (opt?.pats ?? []).flatMap(({ pat, idx }) => {
      const order = data.patterns[pat]
      if (!order) return []
      // gap が idx を超えるのは、停留所順に無い位置（indexOf が -1）のとき
      return (buses[pat] ?? []).map((from) => idx - order.indexOf(from)).filter((gap) => gap > 0 && gap <= idx)
    })
    if (gaps.length > 0) v.live = { stopsAway: Math.min(...gaps) }
  }
}

export async function nowHandler(c: Context): Promise<Response> {
  const q = querySchema.parse(c.req.query())
  const data = getEscapeData()
  // 生成物が無いまま起動しても /v1/health は返す。ここだけ 503 にして原因を名指しする
  if (!data) throw new AppError('CONFIG_MISSING', 503, 'Escape data is not built (run `npm run data`)')

  const station = q.station === undefined ? undefined : data.stations.find((s) => s.code === q.station)
  if (q.station !== undefined && !station) throw notFound('station')

  const now = new Date()
  const st = serviceTime(now, data.dayTypes)
  const patternIds = new Set(Object.keys(data.patterns))

  const [info, wind, forecast, buses] = await Promise.all([
    fetchLinerInfo(),
    fetchWind(),
    fetchForecast(),
    station ? fetchToeiBuses(patternIds) : Promise.resolve(null),
  ])

  const reasons = weatherReasons(wind, forecast)
  let level: StatusLevel = decideLevel(classifyTrainInfo(info?.text ?? null), reasons)
  if (q.demo === 'stopped') level = 'stopped'
  else if (q.demo === 'watch' && level === 'normal') level = 'watch'

  let stationView: { code: string; name: string; options: OptionView[] } | null = null
  if (station) {
    const views = station.options.map((o) => viewOption(o, st.dayType, st.minutes, readConfig().departuresPerOption))
    attachLive(views, station, data, buses)
    stationView = { code: station.code, name: station.name, options: sortOptions(views) }
  }

  const trip = station && q.to ? planTrip(data, station.code, q.to, st.dayType, st.minutes, level === 'stopped') : null

  return c.json({
    now: now.toISOString(),
    serviceDate: st.date,
    dayType: st.dayType,
    status: {
      level,
      headline: HEADLINES[level],
      text: info?.text ?? null,
      updatedAt: info?.updatedAt ?? null,
      // 運行情報が取れていないことを「平常」と見分けられるようにする
      source: readConfig().mockMode ? 'mock' : info ? 'odpt' : 'unavailable',
      demo: q.demo ?? null,
      reasons,
      wind,
      forecast,
    },
    overview: data.stations.map((s) => summarize(s, st.dayType, st.minutes)),
    station: stationView,
    destinations: destinations(data),
    trip,
    data: { generatedAt: data.generatedAt, includesChallengeData: data.includesChallengeData },
  })
}

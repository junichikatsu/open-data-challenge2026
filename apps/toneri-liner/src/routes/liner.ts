import type { Context } from 'hono'
import { z } from 'zod'
import { AppError, badRequest, notFound } from '../errors'
import { getEscapeData } from '../escape/data'
import { nextRuns } from '../escape/liner'
import { serviceTime } from '../escape/time'

/**
 * GET /v1/liner?from=NT-08&to=NT-02
 *
 * 降りる駅アラーム用。from から to へ行くライナーを、少し前に出た列車から順に返す
 * （乗ってから開いた人が「いま乗っている列車」を選べるように、5 分前に出た列車まで含める）。
 * アラーム自体は画面側で動く（関数は 1 回呼ばれるだけ）。
 */

const LOOKBACK_MIN = 5
const COUNT = 5

const code = z.string().regex(/^NT-\d{2}$/)
const querySchema = z.object({ from: code, to: code })

export function linerHandler(c: Context): Response {
  const q = querySchema.parse(c.req.query())
  const data = getEscapeData()
  if (!data) throw new AppError('CONFIG_MISSING', 503, 'Escape data is not built (run `npm run data`)')
  const from = data.stations.findIndex((s) => s.code === q.from)
  const to = data.stations.findIndex((s) => s.code === q.to)
  if (from < 0 || to < 0) throw notFound('station')
  if (from === to) throw badRequest('from と to が同じ駅です')

  const now = new Date()
  const st = serviceTime(now, data.dayTypes)
  const stationOf = (i: number) => {
    const s = data.stations[i]
    return s ? { code: s.code, name: s.name, lat: s.lat, lon: s.lon } : null
  }
  const runs = nextRuns(data, st.dayType, from, to, st.minutes, COUNT, LOOKBACK_MIN).map((r) => ({
    ...r,
    prevStation: stationOf(r.prevIndex),
  }))

  return c.json({
    now: now.toISOString(),
    // 運行日の 0 時（JST）の UNIX ミリ秒。画面は「分」をこれに足して時刻に戻す
    serviceDayStartMs: Date.parse(`${st.date}T00:00:00+09:00`),
    dayType: st.dayType,
    from: stationOf(from),
    to: stationOf(to),
    runs,
  })
}

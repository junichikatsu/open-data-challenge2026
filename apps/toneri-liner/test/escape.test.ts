import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { setEscapeData } from '../src/escape/data'
import type { EscapeData, EscapeOption } from '../src/escape/data'
import { nextDepartures, sortOptions, summarize, viewOption } from '../src/escape/next'
import { classifyTrainInfo, decideLevel, weatherReasons } from '../src/escape/status'
import { clock, serviceTime } from '../src/escape/time'

/**
 * 逃げ道の中身（純関数）と /v1/now の通し。外部 API には出ない（MOCK_MODE 既定）。
 * 生成物 data/generated/escape.json はリポジトリに無いので、手書きの小さなデータを差し込む。
 */

const option = (over: Partial<EscapeOption>): EscapeOption => ({
  id: 'p|x',
  mode: 'bus',
  operator: '都営バス',
  route: '里48',
  dest: '日暮里駅前',
  hubs: ['日暮里駅'],
  stop: '江北駅前',
  pole: 'p',
  walkM: 56,
  dep: { weekday: [], saturday: [], holiday: [] },
  ride: { 日暮里駅: 27 },
  ...over,
})

const DATA: EscapeData = {
  generatedAt: '2026-12-05T00:00:00.000Z',
  includesChallengeData: false,
  dayTypes: { '2026-12-07': 'weekday', '2026-12-05': 'saturday', '2026-11-23': 'holiday' },
  patterns: {},
  stations: [
    {
      code: 'NT-08',
      name: '江北',
      lat: 35.77,
      lon: 139.77,
      options: [
        option({ id: 'a', dep: { weekday: [480, 500, 520, 540, 1450], saturday: [], holiday: [] } }),
        option({
          id: 'b',
          route: '王40',
          dest: '池袋駅東口',
          hubs: ['池袋駅'],
          walkM: 176,
          dep: { weekday: [485], saturday: [600], holiday: [600] },
          ride: { 池袋駅: 37 },
        }),
        option({ id: 'c', dest: '見沼代親水公園駅前', hubs: [], dep: { weekday: [481], saturday: [], holiday: [] }, ride: {} }),
      ],
    },
    { code: 'NT-12', name: '舎人', lat: 35.8, lon: 139.77, options: [] },
  ],
  // 駅の並びは stations と同じ（このデータでは 0 = 江北, 1 = 舎人）
  liner: { weekday: [], saturdayHoliday: [] },
}

describe('運行日（JST）', () => {
  it('UTC で動いていても JST の時刻と曜日で決まる', () => {
    // 2026-12-06 23:30 UTC = 2026-12-07 08:30 JST（月曜）
    const st = serviceTime(new Date('2026-12-06T23:30:00Z'), DATA.dayTypes)
    expect(st).toEqual({ date: '2026-12-07', minutes: 510, dayType: 'weekday' })
  })

  it('0〜2 時台は前日の運行日の 24 時以降として扱う', () => {
    // 2026-12-07 16:10 UTC = 2026-12-08 01:10 JST → 運行日は 12-07 の 25:10
    const st = serviceTime(new Date('2026-12-07T16:10:00Z'), DATA.dayTypes)
    expect(st.date).toBe('2026-12-07')
    expect(st.minutes).toBe(1510)
    expect(clock(st.minutes)).toBe('01:10')
  })

  it('事業者のカレンダーにある祝日は休日ダイヤ、無い日付は曜日で決める', () => {
    expect(serviceTime(new Date('2026-11-23T03:00:00Z'), DATA.dayTypes).dayType).toBe('holiday') // 月曜の祝日
    expect(serviceTime(new Date('2027-06-06T03:00:00Z'), {}).dayType).toBe('holiday') // 日曜
    expect(serviceTime(new Date('2027-06-05T03:00:00Z'), {}).dayType).toBe('saturday')
  })
})

describe('次の便', () => {
  const [a, b, c] = DATA.stations[0]!.options as [EscapeOption, EscapeOption, EscapeOption]

  it('今以降の便を早い順に返す', () => {
    expect(nextDepartures(a, 'weekday', 500, 2)).toEqual([
      { time: '08:20', inMin: 0 },
      { time: '08:40', inMin: 20 },
    ])
  })

  it('平日だけの系統は土休日に「運行なし」になる', () => {
    const v = viewOption(a, 'saturday', 500, 3)
    expect(v.next).toEqual([])
    expect(v.runsToday).toBe(false)
  })

  it('乗り換え駅へ行ける便を先に、その中で早い順に並べる', () => {
    const views = [c, b, a].map((o) => viewOption(o, 'weekday', 470, 3))
    expect(sortOptions(views).map((v) => v.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('駅ごとの逃げ道の濃さ', () => {
  it('乗り換え駅へ行けない便は数えない', () => {
    const s = summarize(DATA.stations[0]!, 'weekday', 470)
    // a の 480/500/520 と b の 485。c（乗り換え駅なし）の 481 は数えない
    expect(s).toMatchObject({ next60: 4, nextInMin: 10, level: 'ok' })
  })

  it('60 分以内に無ければ none。次の便までの分は出す', () => {
    expect(summarize(DATA.stations[0]!, 'weekday', 600)).toMatchObject({ next60: 0, nextInMin: 850, level: 'none' })
    expect(summarize(DATA.stations[1]!, 'weekday', 470)).toMatchObject({ next60: 0, nextInMin: null, level: 'none' })
  })
})

describe('運行状況の判定', () => {
  it('実際の平常時の文面を平常と読む', () => {
    expect(classifyTrainInfo('現在、１５分以上の遅延はありません。')).toBe('normal')
  })

  it('見合わせと遅れを読み分け、取れなかった場合は unknown にする', () => {
    expect(classifyTrainInfo('強風の影響により、全線で運転を見合わせています。')).toBe('stopped')
    expect(classifyTrainInfo('車両点検の影響により、一部列車に遅れが出ています。')).toBe('delay')
    expect(classifyTrainInfo(null)).toBe('unknown')
  })

  it('平常でも風が強ければ注意にする', () => {
    const wind = { maxMs: 12.3, at: '東京', observedAt: '', stations: [{ name: '東京', ms: 12.3 }] }
    const reasons = weatherReasons(wind, { today: '北の風 やや強く', tomorrow: null, weatherToday: '晴れ' })
    expect(reasons).toHaveLength(2)
    expect(decideLevel('normal', reasons)).toBe('watch')
    expect(decideLevel('normal', [])).toBe('normal')
    expect(decideLevel('stopped', [])).toBe('stopped')
  })
})

describe('GET /v1/now', () => {
  const app = createApp()

  beforeEach(() => setEscapeData(DATA))
  afterEach(() => setEscapeData(undefined))

  it('トリガーのパス配下で、全駅の概要と選んだ駅の逃げ道を返す', async () => {
    const res = await app.request('/toneri-liner/v1/now?station=NT-08')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      status: { level: string; source: string }
      overview: unknown[]
      station: { name: string; options: unknown[] }
    }
    expect(body.status.source).toBe('mock')
    expect(body.overview).toHaveLength(2)
    expect(body.station.name).toBe('江北')
    expect(body.station.options).toHaveLength(3)
  })

  it('demo=stopped は訓練表示として見合わせにする', async () => {
    const res = await app.request('/v1/now?demo=stopped')
    const body = (await res.json()) as { status: { level: string; demo: string }; station: unknown }
    expect(body.status).toMatchObject({ level: 'stopped', demo: 'stopped' })
    expect(body.station).toBeNull()
  })

  it('駅コードの形式違いは 400、存在しない駅は 404', async () => {
    expect((await app.request('/v1/now?station=江北')).status).toBe(400)
    expect((await app.request('/v1/now?station=NT-99')).status).toBe(404)
  })

  it('データ未生成のときは 503 で理由を返し、/v1/health は生きている', async () => {
    setEscapeData(undefined)
    expect((await app.request('/v1/now')).status).toBe(503)
    expect((await app.request('/v1/health')).status).toBe(200)
  })
})

// ---------------------------------------------------------------------------
// 行き先から探す・ライナーの次の列車（駅の並びを本物どおり 日暮里=0, 西日暮里=1 にした別データ）

import { destinations, planTrip } from '../src/escape/trip'
import { nextRuns, runOf } from '../src/escape/liner'

const N = null
const LINE: EscapeData = {
  ...DATA,
  stations: [
    { code: 'NT-01', name: '日暮里', lat: 35.7288, lon: 139.7711, options: [] },
    { code: 'NT-02', name: '西日暮里', lat: 35.7337, lon: 139.7682, options: [] },
    {
      code: 'NT-03',
      name: '赤土小学校前',
      lat: 35.7429,
      lon: 139.769,
      options: [option({ id: 'x', route: '端44', dest: '北千住駅前', hubs: ['北千住駅'], dep: { weekday: [500, 530], saturday: [], holiday: [] }, ride: { 北千住駅: 24 } })],
    },
    {
      // 赤土小学校前から約 1km。歩いて行くと間に合わない近い便より、こちらの方が早いことがある
      code: 'NT-04',
      name: '熊野前',
      lat: 35.7485,
      lon: 139.7698,
      options: [option({ id: 'y', route: '端44', dest: '北千住駅前', hubs: ['北千住駅'], walkM: 37, dep: { weekday: [510], saturday: [], holiday: [] }, ride: { 北千住駅: 20 } })],
    },
  ],
  liner: {
    // 熊野前(3) → 赤土小学校前(2) → 西日暮里(1) → 日暮里(0)
    weekday: [
      { n: '801A', a: [506, 504, 502, N], d: [N, 504, 502, 500] },
      { n: '803A', a: [516, 514, 512, N], d: [N, 514, 512, 510] },
      { n: '802B', a: [N, 506, 508, 510], d: [504, 506, 508, N] },
    ],
    saturdayHoliday: [],
  },
}

describe('ライナーの次の列車（降りる駅アラーム）', () => {
  it('熊野前 → 西日暮里: 手前の駅（赤土小学校前）の発車時刻を持つ', () => {
    const run = runOf(LINE.liner.weekday[0]!, 3, 1)
    expect(run).toEqual({ train: '801A', dep: 500, arr: 504, prevDep: 502, prevIndex: 2 })
  })

  it('逆方向の列車は選ばない', () => {
    expect(runOf(LINE.liner.weekday[2]!, 3, 1)).toBeNull()
  })

  it('隣の駅へ行くなら、手前の駅 = 乗った駅で、発車時刻に知らせる', () => {
    expect(runOf(LINE.liner.weekday[0]!, 2, 1)).toMatchObject({ prevDep: 502, prevIndex: 2 })
  })

  it('少し前に出た列車も「いま乗っている列車」として返す', () => {
    const runs = nextRuns(LINE, 'weekday', 3, 1, 503, 5, 5)
    expect(runs.map((r) => r.train)).toEqual(['801A', '803A'])
    expect(runs[0]).toMatchObject({ depTime: '08:20', arrTime: '08:24', inMin: -3 })
  })
})

describe('行き先から探す', () => {
  it('行き先の一覧はライナーで行ける駅を先に並べる', () => {
    const names = destinations(LINE).map((d) => d.name)
    expect(names.slice(0, 2).sort()).toEqual(['日暮里駅', '西日暮里駅'])
    expect(names).toContain('北千住駅')
  })

  it('歩く時間を足して、いちばん早く着く便を選ぶ', () => {
    // 08:15 に赤土小学校前。近くの便(08:20 発・24 分)は 08:44 着、熊野前まで歩いて 08:30 発(20 分)は 08:50 着
    const plan = planTrip(LINE, 'NT-03', '北千住駅', 'weekday', 495, false)!
    expect(plan.routes).toHaveLength(1) // 同じ系統・同じ行先は早い方だけ
    expect(plan.routes[0]).toMatchObject({ stationCode: 'NT-03', depTime: '08:20', arrTime: '08:44', totalMin: 29 })
  })

  it('近くの便に間に合わなければ、隣の駅まで歩く案が出る', () => {
    // 08:19 だと 08:20 発に歩いて間に合わない（徒歩 1 分 + 余裕なし → 08:50 発になる）
    const plan = planTrip(LINE, 'NT-03', '北千住駅', 'weekday', 500, false)!
    expect(plan.routes[0]).toMatchObject({ stationCode: 'NT-04', depTime: '08:30', arrTime: '08:50' })
    expect(plan.routes[0]!.walkToStationM).toBeGreaterThan(500)
  })

  it('日暮里・西日暮里はライナーの次の列車も出し、見合わせ中は印を付ける', () => {
    const plan = planTrip(LINE, 'NT-04', '西日暮里駅', 'weekday', 495, true)!
    expect(plan.liner).toMatchObject({ train: '801A', depTime: '08:20', arrTime: '08:24', suspended: true })
  })
})

describe('GET /v1/liner', () => {
  const app = createApp()
  beforeEach(() => setEscapeData(LINE))
  afterEach(() => setEscapeData(undefined))

  it('from / to の検証', async () => {
    expect((await app.request('/v1/liner?from=NT-04')).status).toBe(400)
    expect((await app.request('/v1/liner?from=NT-04&to=NT-04')).status).toBe(400)
    expect((await app.request('/v1/liner?from=NT-04&to=NT-99')).status).toBe(404)
  })

  it('運行日の 0 時と、手前の駅の座標を返す', async () => {
    const res = await app.request('/toneri-liner/v1/liner?from=NT-04&to=NT-02')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { serviceDayStartMs: number; to: { name: string } }
    expect(body.to.name).toBe('西日暮里')
    expect(new Date(body.serviceDayStartMs).getUTCHours()).toBe(15) // JST 0 時 = UTC 15 時
  })
})

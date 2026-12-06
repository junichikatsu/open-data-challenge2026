import { describe, expect, it } from 'vitest'
// 画面側のアラーム判定（純関数だけを取り出して確かめる）
// @ts-expect-error 型定義の無い素の JS
import { distM, dueStage } from '../web/src/alarm.js'

/** 熊野前 → 西日暮里。手前の駅は赤土小学校前 */
const kumanomae = { code: 'NT-04', name: '熊野前', lat: 35.748513, lon: 139.769828 }
const akado = { code: 'NT-03', name: '赤土小学校前', lat: 35.742868, lon: 139.769025 }
const nishiNippori = { code: 'NT-02', name: '西日暮里', lat: 35.733739, lon: 139.768169 }

const T0 = Date.parse('2026-12-07T08:00:00+09:00')
const min = (m: number) => T0 + m * 60_000
const state = {
  train: '801A',
  depMs: min(0),
  prevDepMs: min(2),
  arrMs: min(4),
  from: kumanomae,
  to: nishiNippori,
  prev: akado,
  stage: 0 as const,
  startedAt: T0,
}

describe('降りる駅アラームの判定', () => {
  it('時刻表だけ: 手前の駅を出る時刻で 1、到着 30 秒前で 2', () => {
    expect(dueStage(state, min(1), null)).toBe(0)
    expect(dueStage(state, min(2), null)).toBe(1)
    expect(dueStage(state, min(3.5), null)).toBe(2)
  })

  it('現在地: 遅れていても、手前の駅を過ぎたところで 1、300m を切ったら 2', () => {
    // 時刻表ではまだ手前の駅を出ていない時刻に、位置だけが進んでいる場合
    const between = { lat: (akado.lat + nishiNippori.lat) / 2, lon: (akado.lon + nishiNippori.lon) / 2 }
    expect(dueStage(state, min(0.5), kumanomae)).toBe(0)
    expect(dueStage(state, min(0.5), akado)).toBe(0) // 手前の駅に停車中はまだ
    expect(dueStage(state, min(0.5), between)).toBe(1)
    expect(dueStage(state, min(0.5), { lat: 35.7355, lon: 139.7683 })).toBe(2)
  })

  it('駅間距離の確認（赤土小学校前 → 西日暮里 は約 1km）', () => {
    expect(distM(akado, nishiNippori)).toBeGreaterThan(900)
    expect(distM(akado, nishiNippori)).toBeLessThan(1100)
  })
})

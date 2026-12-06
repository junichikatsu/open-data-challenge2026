/**
 * 「逃げ道」データ（scripts/build-data.mjs の生成物）の型と読み込み口。
 * - 本番はビルド時に esbuild の define で __ESCAPE_DATA__ に埋め込まれる
 * - ローカルとテストは setEscapeData で差し込む（node:fs をここに持ち込まない）
 */

export type DayType = 'weekday' | 'saturday' | 'holiday'

export interface EscapeOption {
  id: string
  mode: 'bus' | 'tram'
  operator: string
  route: string
  dest: string
  /** この便で乗り換えられる鉄道駅。空なら「逃げ道」にはならない */
  hubs: string[]
  stop: string
  walkM: number
  /** のりばの ID（停留所の標柱・電停） */
  pole: string
  /** 都営バスのみ: リアルタイム位置と突き合わせる系統パターンと、その中での停留所の順番 */
  pats?: { pat: string; idx: number }[]
  /** 運行日の 0 時からの分。深夜便は 1440 以上 */
  dep: Record<DayType, number[]>
  /** 乗り場から各乗り換え駅までの所要分（便の時刻表の中央値） */
  ride: Record<string, number>
}

export interface EscapeStation {
  code: string
  name: string
  lat: number
  lon: number
  options: EscapeOption[]
}

/** ライナー 1 列車。a / d は駅順（0 = 日暮里 … 12 = 見沼代親水公園）の着・発時刻（分）。停まらない駅は null */
export interface LinerTrain {
  n: string
  a: (number | null)[]
  d: (number | null)[]
}

export interface EscapeData {
  generatedAt: string
  includesChallengeData: boolean
  dayTypes: Record<string, string>
  patterns: Record<string, string[]>
  stations: EscapeStation[]
  liner: { weekday: LinerTrain[]; saturdayHoliday: LinerTrain[] }
}

let injected: EscapeData | undefined

export function setEscapeData(data: EscapeData | undefined): void {
  injected = data
}

export function getEscapeData(): EscapeData | undefined {
  if (injected) return injected
  return typeof __ESCAPE_DATA__ === 'undefined' ? undefined : __ESCAPE_DATA__
}

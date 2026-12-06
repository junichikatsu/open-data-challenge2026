import type { DayType, EscapeData, LinerTrain } from './data'
import { clock } from './time'

/** ライナーの時刻表の読み取り。純関数 */

export interface LinerRun {
  train: string
  /** 乗る駅の発車（分） */
  dep: number
  /** 降りる駅の到着（分） */
  arr: number
  /** 降りる駅の 1 つ手前の駅を出る時刻（分）。ここで「次は降りる駅」と知らせる */
  prevDep: number
  /** 降りる駅の 1 つ手前の駅の順番（0 = 日暮里） */
  prevIndex: number
}

export interface LinerRunView extends LinerRun {
  depTime: string
  arrTime: string
  prevDepTime: string
  /** 今から発車まで（分）。発車済みならマイナス */
  inMin: number
}

export function linerTrains(data: EscapeData, dayType: DayType): LinerTrain[] {
  return dayType === 'weekday' ? data.liner.weekday : data.liner.saturdayHoliday
}

export function runOf(train: LinerTrain, from: number, to: number): LinerRun | null {
  if (from === to) return null
  const dep = train.d[from]
  const arr = train.a[to] ?? train.d[to]
  if (dep == null || arr == null || arr <= dep) return null
  // 日暮里（0）へ向かうなら手前は to + 1、見沼代親水公園（12）へ向かうなら to - 1
  const prevIndex = from > to ? to + 1 : to - 1
  const prevDep = prevIndex === from ? dep : (train.d[prevIndex] ?? dep)
  return { train: train.n, dep, arr, prevDep, prevIndex }
}

/**
 * from から to へ行く列車を、発車の早い順に count 本。
 * lookbackMin 分前までに発車した列車も含める（「いま乗っている列車」を選べるようにする）
 */
export function nextRuns(
  data: EscapeData,
  dayType: DayType,
  from: number,
  to: number,
  nowMin: number,
  count: number,
  lookbackMin = 0,
): LinerRunView[] {
  const out: LinerRunView[] = []
  for (const t of linerTrains(data, dayType)) {
    const run = runOf(t, from, to)
    if (!run || run.dep < nowMin - lookbackMin) continue
    out.push({
      ...run,
      depTime: clock(run.dep),
      arrTime: clock(run.arr),
      prevDepTime: clock(run.prevDep),
      inMin: run.dep - nowMin,
    })
  }
  return out.sort((a, b) => a.dep - b.dep).slice(0, count)
}

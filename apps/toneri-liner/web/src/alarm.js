// @ts-check
/**
 * 降りる駅アラーム。サーバには頼らず、画面の中だけで動く（関数は列車を選ぶときに 1 回呼ばれるだけ）。
 *
 * 知らせるのは 2 回:
 *   1. 「次は〇〇」: 降りる駅のひとつ手前を出たとき。混んだ車内でドアまで移動する時間をとる
 *   2. 「着きます」: 到着の 30 秒前、または降りる駅まで 300m を切ったとき
 *
 * きっかけは時刻表と現在地の 2 つで、早い方で鳴らす。遅れていると時刻表は早めに鳴る（早い分には困らない）。
 * 現在地が取れれば遅れても正しい位置で鳴る。
 *
 * ブラウザの制約:
 *   - 画面が消える・別アプリに切り替わると JS が止まる → Wake Lock で画面を消さない
 *   - 音は利用者の操作の中で AudioContext を作らないと鳴らない → arm() はボタンの click から呼ぶ
 *   - iPhone の Safari は振動（navigator.vibrate）に対応していない
 */

const STORE_KEY = 'toneri-liner:alarm'
const ARRIVE_LEAD_MS = 30_000
const NEAR_TARGET_M = 300
/** 手前の駅を過ぎたと判定する余裕（駅間距離からこれだけ近づいたら） */
const PASSED_MARGIN_M = 120
/** 位置の精度がこれより悪ければ使わない */
const MAX_ACCURACY_M = 200
/** 到着予定からこれだけ過ぎても止められていなければ、乗り過ごしの案内を出す */
const MISSED_AFTER_MS = 3 * 60_000
/** これより古いアラームは復元しない */
const STALE_AFTER_MS = 30 * 60_000

/**
 * @typedef {{ code: string, name: string, lat: number, lon: number }} Station
 * @typedef {{
 *   train: string, depMs: number, arrMs: number, prevDepMs: number,
 *   from: Station, to: Station, prev: Station,
 *   stage: 0 | 1 | 2, startedAt: number
 * }} AlarmState
 * @typedef {{ stage: 1 | 2, missed: boolean, state: AlarmState }} AlarmEvent
 */

/** @param {{lat: number, lon: number}} a @param {{lat: number, lon: number}} b */
export function distM(a, b) {
  const r = (/** @type {number} */ x) => (x * Math.PI) / 180
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2
  return Math.round(12_742_000 * Math.asin(Math.sqrt(h)))
}

/**
 * 今の状態で鳴らすべき段階。純関数（テストしやすいように時刻と位置を引数で受ける）
 * @param {AlarmState} s
 * @param {number} now
 * @param {{lat: number, lon: number} | null} pos
 * @returns {0 | 1 | 2}
 */
export function dueStage(s, now, pos) {
  let due = /** @type {0 | 1 | 2} */ (0)
  if (now >= s.prevDepMs) due = 1
  if (now >= s.arrMs - ARRIVE_LEAD_MS) due = 2
  if (pos) {
    const toTarget = distM(pos, s.to)
    const span = distM(s.prev, s.to)
    if (due < 1 && toTarget < span - PASSED_MARGIN_M) due = 1
    if (toTarget < NEAR_TARGET_M) due = 2
  }
  return due
}

/**
 * @param {{ onEvent: (e: AlarmEvent) => void, onTick: (s: AlarmState, gps: string) => void, onEnd: () => void }} hooks
 */
export function createAlarm(hooks) {
  /** @type {AlarmState | null} */
  let state = null
  /** @type {{lat: number, lon: number} | null} */
  let pos = null
  let gpsText = '現在地: 使っていません（時刻表で知らせます）'
  /** @type {number | null} */
  let watchId = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null
  /** @type {AudioContext | null} */
  let audio = null
  /** @type {any} */
  let wakeLock = null
  let missedShown = false

  const save = () => (state ? localStorage.setItem(STORE_KEY, JSON.stringify(state)) : localStorage.removeItem(STORE_KEY))

  async function keepScreenOn() {
    try {
      // @ts-ignore 型定義の無いブラウザがある
      if (navigator.wakeLock && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen')
    } catch {
      // 省電力モードなどで断られることがある。鳴らすことはできるので続ける
    }
  }

  function startGps() {
    if (!navigator.geolocation || watchId !== null) return
    gpsText = '現在地: 取得中…'
    watchId = navigator.geolocation.watchPosition(
      (p) => {
        if (p.coords.accuracy > MAX_ACCURACY_M) {
          gpsText = `現在地: 精度が低いため時刻表で知らせます（±${Math.round(p.coords.accuracy)}m）`
          return
        }
        pos = { lat: p.coords.latitude, lon: p.coords.longitude }
        if (state) gpsText = `現在地: ${state.to.name}まで約${(distM(pos, state.to) / 1000).toFixed(1)}km`
        check()
      },
      () => {
        gpsText = '現在地: 使えません（時刻表で知らせます）'
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20_000 },
    )
  }

  /** @param {1 | 2} stage */
  function ring(stage) {
    if (navigator.vibrate) navigator.vibrate(stage === 2 ? [600, 200, 600, 200, 600, 200, 600] : [400, 200, 400])
    if (!audio) return
    if (audio.state === 'suspended') void audio.resume()
    const beeps = stage === 2 ? 6 : 3
    for (let i = 0; i < beeps; i++) {
      const t = audio.currentTime + i * 0.45
      const osc = audio.createOscillator()
      const gain = audio.createGain()
      osc.type = 'square'
      osc.frequency.value = stage === 2 ? 1320 : 880
      gain.gain.setValueAtTime(0.0001, t)
      gain.gain.exponentialRampToValueAtTime(0.35, t + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3)
      osc.connect(gain).connect(audio.destination)
      osc.start(t)
      osc.stop(t + 0.32)
    }
  }

  function check() {
    if (!state) return
    const now = Date.now()
    const due = dueStage(state, now, pos)
    if (due > state.stage) {
      state.stage = due
      save()
      ring(due)
      hooks.onEvent({ stage: due, missed: false, state })
    } else if (state.stage === 2 && !missedShown && now > state.arrMs + MISSED_AFTER_MS) {
      missedShown = true
      ring(2)
      hooks.onEvent({ stage: 2, missed: true, state })
    }
    hooks.onTick(state, gpsText)
  }

  function onVisible() {
    if (document.visibilityState !== 'visible' || !state) return
    void keepScreenOn()
    check()
  }

  /** @param {AlarmState} s */
  function begin(s) {
    state = s
    missedShown = false
    save()
    void keepScreenOn()
    startGps()
    document.addEventListener('visibilitychange', onVisible)
    timer = setInterval(check, 1000)
    check()
  }

  return {
    /**
     * ボタンの click の中から呼ぶ（音を鳴らす許可がその操作に結びつくため）
     * @param {Omit<AlarmState, 'stage' | 'startedAt'>} s
     */
    arm(s) {
      this.stop(false)
      try {
        audio = new AudioContext()
      } catch {
        audio = null
      }
      begin({ ...s, stage: 0, startedAt: Date.now() })
    },

    /** 前回のアラームが残っていれば再開する。音は次の操作まで鳴らせないことがある */
    restore() {
      const raw = localStorage.getItem(STORE_KEY)
      if (!raw) return false
      try {
        const s = /** @type {AlarmState} */ (JSON.parse(raw))
        if (Date.now() > s.arrMs + STALE_AFTER_MS) {
          localStorage.removeItem(STORE_KEY)
          return false
        }
        begin(s)
        return true
      } catch {
        localStorage.removeItem(STORE_KEY)
        return false
      }
    },

    /** 復元後、最初の操作で音を使えるようにする */
    unlockAudio() {
      if (!audio) {
        try {
          audio = new AudioContext()
        } catch {
          audio = null
        }
      }
      if (audio?.state === 'suspended') void audio.resume()
    },

    test() {
      this.unlockAudio()
      ring(1)
    },

    stop(notify = true) {
      if (timer) clearInterval(timer)
      timer = null
      if (watchId !== null) navigator.geolocation.clearWatch(watchId)
      watchId = null
      pos = null
      document.removeEventListener('visibilitychange', onVisible)
      if (wakeLock) void wakeLock.release().catch(() => {})
      wakeLock = null
      state = null
      save()
      if (notify) hooks.onEnd()
    },

    get active() {
      return state !== null
    },
  }
}

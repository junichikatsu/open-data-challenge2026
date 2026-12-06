// @ts-check
/**
 * 画面の配線。3 つのタブ（行き先から・降りる駅アラーム・駅ごと）と、上部の運行状況。
 * /v1/now を 30 秒ごとに取り、降りる駅アラームは /v1/liner で列車を選んだあと画面の中だけで動く。
 */
import { createAlarm } from './alarm.js'
import { api, ApiError } from './api.js'
import { byId, el, replaceChildren } from './dom.js'

const KEY = {
  station: 'toneri-liner:station',
  to: 'toneri-liner:to',
  tab: 'toneri-liner:tab',
  alFrom: 'toneri-liner:alarmFrom',
  alTo: 'toneri-liner:alarmTo',
}
const POLL_MS = 30_000
const WALK_M_PER_MIN = 70 // サーバ（src/escape/trip.ts）と同じ。直線距離からの概算
const DEFAULT_ALIGHT = 'NT-02' // 西日暮里。いちばん降り忘れの多い駅
const DEST_FIRST = 8 // 行き先のボタンを最初に出す数

const TABS = ['trip', 'alarm', 'line']

// ?station=NT-08&to=池袋駅&tab=alarm&demo=1 で状態を指定して開ける（リンクを共有できる）
const query = new URLSearchParams(location.search)
const validCode = (/** @type {string | null} */ v) => (v && /^NT-[0-9]{2}$/.test(v) ? v : null)
const queryTab = query.get('tab')

/** @type {{ tab: string, station: string | null, to: string | null, demo: boolean, last: any, destOpen: boolean, alFrom: string | null, alTo: string, runs: any }} */
const state = {
  tab: queryTab && TABS.includes(queryTab) ? queryTab : (localStorage.getItem(KEY.tab) ?? 'trip'),
  station: validCode(query.get('station')) ?? localStorage.getItem(KEY.station),
  to: query.get('to') ?? localStorage.getItem(KEY.to),
  demo: query.get('demo') === '1',
  last: null,
  destOpen: false,
  alFrom: validCode(query.get('station')) ?? localStorage.getItem(KEY.alFrom) ?? localStorage.getItem(KEY.station),
  alTo: localStorage.getItem(KEY.alTo) ?? DEFAULT_ALIGHT,
  runs: null,
}

// ---------------------------------------------------------------------------
// 共通

/** @param {string} message */
function showError(message) {
  const box = byId('error')
  box.textContent = message
  box.hidden = false
}

/** @param {unknown} err */
function errorText(err) {
  return err instanceof ApiError ? `${err.code}: ${err.message}` : '通信に失敗しました。電波の良い場所で開き直してください。'
}

/** @param {string} iso */
function hhmm(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** @param {number} ms */
function clockOf(ms) {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** @param {number} min */
function waitLabel(min) {
  if (min <= 0) return 'まもなく'
  if (min < 90) return `あと${min}分`
  return `あと${Math.floor(min / 60)}時間${min % 60}分`
}

const DAY_LABEL = { weekday: '平日ダイヤ', saturday: '土曜ダイヤ', holiday: '休日ダイヤ' }

/** @returns {any[]} */
const overview = () => state.last?.overview ?? []
/** @param {string | null} code */
const stationName = (code) => overview().find((s) => s.code === code)?.name ?? ''

/**
 * select に駅を並べる（北が上。地図と同じ向き）
 * @param {HTMLSelectElement} select @param {string | null} value @param {string} placeholder
 */
function fillStations(select, value, placeholder) {
  if (select.options.length <= 1) {
    replaceChildren(select, [
      el('option', { text: placeholder, attrs: { value: '' } }),
      ...[...overview()].reverse().map((s) => el('option', { text: s.name, attrs: { value: s.code } })),
    ])
  }
  select.value = value ?? ''
}

function setTab(/** @type {string} */ tab) {
  state.tab = tab
  localStorage.setItem(KEY.tab, tab)
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === tab))
  for (const p of document.querySelectorAll('[data-pane]')) {
    const pane = /** @type {HTMLElement} */ (p)
    // 駅の詳細は駅を選ぶまで隠したまま（renderDetail が開け閉めする）
    pane.hidden = pane.getAttribute('data-pane') !== tab || (pane.id === 'detail' && !state.last?.station)
  }
  if (tab === 'alarm' && !alarm.active) void loadRuns()
}

// ---------------------------------------------------------------------------
// 運行状況

/** @param {any} res */
function renderStatus(res) {
  const s = res.status
  byId('status').className = `status ${s.level}`
  byId('status-headline').textContent = (s.demo ? '【訓練表示】' : '') + s.headline

  const text =
    s.source === 'odpt' ? s.text : s.source === 'mock' ? '（モック動作中。運行情報は取得していません）' : '運行情報を取得できませんでした'
  byId('status-text').textContent = s.demo === 'stopped' ? `実際の運行情報: ${text}` : text

  const parts = []
  if (s.wind) parts.push(`いまの風 ${s.wind.stations.map((/** @type {any} */ w) => `${w.name} ${w.ms.toFixed(1)}m/s`).join('・')}`)
  if (s.forecast) parts.push(`予報 ${s.forecast.today}`)
  byId('status-weather').textContent = parts.join(' ／ ')

  byId('status-meta').textContent = `${hhmm(res.now)} 更新・${DAY_LABEL[/** @type {'weekday'} */ (res.dayType)] ?? ''}`
}

// ---------------------------------------------------------------------------
// 行き先から

/** @param {any[]} dests */
function renderDestinations(dests) {
  const shown = state.destOpen ? dests : dests.slice(0, DEST_FIRST)
  // 選んでいる行き先が畳んだ側にあれば、それも出す
  if (state.to && !shown.some((d) => d.name === state.to)) {
    const picked = dests.find((d) => d.name === state.to)
    if (picked) shown.push(picked)
  }
  replaceChildren(
    byId('dest-chips'),
    shown.map((d) =>
      el('button', {
        text: d.name.replace(/駅$/, ''),
        attrs: { type: 'button', 'aria-pressed': String(d.name === state.to) },
        on: { click: () => selectDestination(d.name) },
      }),
    ),
  )
  const more = byId('dest-more')
  more.hidden = dests.length <= DEST_FIRST
  more.textContent = state.destOpen ? '少なく表示' : `ほかの行き先（${dests.length - DEST_FIRST}）`
}

/** @param {any} r */
function routeCard(r) {
  const walk =
    r.walkToStationM === 0
      ? el('p', { class: 'walk', text: `${r.stationName}駅から徒歩${r.walkMin}分ほど` })
      : el('p', {
          class: 'walk far',
          text: `${r.stationName}駅のそばまで歩く（約${(r.walkToStationM / 1000).toFixed(1)}km・徒歩${r.walkMin}分ほど）`,
        })
  return el('div', { class: 'card' }, [
    el('p', { class: 'arr' }, [el('span', { text: `${r.arrTime} 着` }), el('small', { text: `目安・${waitLabel(r.totalMin).replace('あと', '')}後` })]),
    el('p', { class: 'how' }, [
      el('span', { class: `badge ${r.mode}`, text: r.route }),
      el('span', { text: ` ${r.depTime} 発 ${r.dest}行き（乗車${r.rideMin}分）` }),
    ]),
    el('p', { class: 'walk', text: `のりば: ${r.stop}・${r.operator}${r.later.length ? `・次は ${r.later.join(' / ')}` : ''}` }),
    walk,
  ])
}

/** @param {any} res */
function renderTrip(res) {
  const box = byId('trip')
  if (!state.station || !state.to) {
    replaceChildren(box, [
      el('p', { class: 'note', text: !state.station ? '出発する駅を選んでください。' : '行き先を選んでください。' }),
    ])
    return
  }
  const trip = res.trip
  if (!trip) {
    replaceChildren(box, [])
    return
  }
  /** @type {Node[]} */
  const nodes = [el('h2', { class: 'trip-title', text: `${trip.from.name} → ${trip.to.replace(/駅$/, '')}` })]

  if (trip.liner) {
    const l = trip.liner
    nodes.push(
      el('div', { class: `card liner${l.suspended ? ' suspended' : ''}` }, [
        el('p', { class: 'arr' }, [
          el('span', { text: `${l.arrTime} 着` }),
          el('small', { text: l.suspended ? '運転見合わせ中' : waitLabel(l.inMin).replace('あと', '発車まで') }),
        ]),
        el('p', { class: 'how' }, [
          el('span', { class: 'badge', text: 'ライナー' }),
          el('span', { text: ` ${l.depTime} 発（${trip.from.name}駅）` }),
        ]),
        ...(l.suspended
          ? [el('p', { class: 'walk', text: '下のバス・都電を使ってください。' })]
          : [
              el('button', {
                class: 'btn small',
                text: 'この列車で降りる駅アラーム',
                attrs: { type: 'button' },
                on: { click: () => openAlarmFor(trip.from.code, trip.to) },
              }),
            ]),
      ]),
    )
  } else if (res.status.level !== 'stopped' && trip.from.code !== 'NT-01' && trip.from.code !== 'NT-02') {
    nodes.push(
      el('p', {
        class: 'note',
        text: 'ふだんはライナーで日暮里・西日暮里へ出て乗り換えるのが早いことが多いです。ここでは、ライナーを使わずに行ける道（バス・都電）を出しています。',
      }),
    )
  }

  if (trip.routes.length === 0) {
    const where = `${trip.from.name}駅の周り（歩いて行ける範囲の駅を含む）`
    nodes.push(
      trip.liner && !trip.liner.suspended
        ? el('p', { class: 'note', text: `ライナーが止まったときに使える、${where}から${trip.to}へのバス・都電は今日このあとありません。` })
        : el('p', { class: 'empty', text: `今日このあと、${where}から${trip.to}へ行けるバス・都電は見つかりませんでした。` }),
    )
  } else {
    nodes.push(el('p', { class: 'note', text: 'バス・都電（早く着く順）' }), ...trip.routes.map(routeCard))
  }
  replaceChildren(box, nodes)
}

/** @param {string} name */
function selectDestination(name) {
  state.to = name
  localStorage.setItem(KEY.to, name)
  void load()
}

// ---------------------------------------------------------------------------
// 駅ごと

/** @param {any} s */
function countLabel(s) {
  if (s.level === 'none') return s.nextInMin === null ? '本日はもう無し' : `なし（次は${waitLabel(s.nextInMin).replace('あと', '')}後）`
  return `${s.next60}本・次は${s.nextInMin <= 0 ? 'まもなく' : `${s.nextInMin}分後`}`
}

/** @param {any[]} list */
function renderLine(list) {
  const rows = [...list].reverse().map((s) =>
    el('li', {}, [
      el(
        'button',
        {
          attrs: { type: 'button', 'aria-current': String(s.code === state.station) },
          on: { click: () => selectStation(s.code, true) },
        },
        [
          el('span', { class: 'mark' }, [el('span', { class: `dot ${s.level}` })]),
          el('span', { text: s.name }),
          el('span', { class: `count ${s.level}`, text: countLabel(s) }),
        ],
      ),
    ]),
  )
  replaceChildren(byId('line'), rows)
}

/** @param {any} o */
function optionNode(o) {
  const walkMin = Math.max(1, Math.round(o.walkM / WALK_M_PER_MIN))
  const children = [
    el('div', { class: 'option-head' }, [
      el('span', { class: `badge ${o.mode}`, text: o.route }),
      el('span', { class: 'dest', text: `${o.dest} 行き` }),
      el('span', { class: 'operator', text: o.operator }),
    ]),
  ]
  if (o.hubs.length > 0) children.push(el('p', { class: 'hubs', text: `乗り換え: ${o.hubs.join('・')}` }))
  children.push(el('p', { class: 'stop', text: `のりば: ${o.stop}（駅から約${o.walkM}m・徒歩${walkMin}分ほど）` }))

  const times = el('p', { class: 'times' })
  const first = o.next[0]
  if (first) {
    times.append(el('span', { class: 'first', text: first.time }), el('span', { class: 'wait', text: waitLabel(first.inMin) }))
    for (const n of o.next.slice(1)) times.append(el('span', { class: 'later', text: n.time }))
  } else {
    times.append(el('span', { class: 'ended', text: o.runsToday ? '本日の便は終了しました' : '本日は運行がありません' }))
  }
  children.push(times)
  if (o.live) children.push(el('span', { class: 'live', text: `バス接近中: ${o.live.stopsAway}つ前の停留所を通過` }))
  return el('li', { class: 'option' }, children)
}

/**
 * 逃げ道のある駅のうち、いちばん近いもの（駅どうしの直線距離）
 * @param {string} code
 * @returns {{ s: any, m: number } | null}
 */
function nearestWithEscape(code) {
  const here = overview().find((s) => s.code === code)
  if (!here) return null
  const meters = (/** @type {any} */ s) =>
    Math.hypot((s.lat - here.lat) * 111_000, (s.lon - here.lon) * 111_000 * Math.cos((here.lat * Math.PI) / 180))
  return (
    overview()
      .filter((s) => s.level !== 'none')
      .map((s) => ({ s, m: Math.round(meters(s)) }))
      .sort((a, b) => a.m - b.m)[0] ?? null
  )
}

/** @param {any} station */
function renderDetail(station) {
  const box = byId('detail')
  box.hidden = !station || state.tab !== 'line'
  if (!station) return
  byId('detail-title').textContent = `${station.name}駅からの逃げ道`

  const useful = station.options.filter((/** @type {any} */ o) => o.hubs.length > 0)
  const others = station.options.filter((/** @type {any} */ o) => o.hubs.length === 0)
  const running = useful.filter((/** @type {any} */ o) => o.next.length > 0)

  /** @type {Node[]} */
  const nodes = []
  if (running.length === 0) {
    nodes.push(
      el('li', {
        class: 'empty',
        text: 'この駅の近く（300m以内）から、ほかの鉄道駅へ行けるバス・都電は今日このあと見つかりません（都営バス・都電・国際興業バスの時刻表データの範囲）。',
      }),
    )
    const alt = nearestWithEscape(station.code)
    if (alt) {
      nodes.push(
        el('li', { class: 'option' }, [
          el('p', { class: 'hubs', text: `逃げ道のあるいちばん近い駅: ${alt.s.name}（約${(alt.m / 1000).toFixed(1)}km・徒歩${Math.round(alt.m / WALK_M_PER_MIN)}分ほど）` }),
          el('button', { class: 'btn', text: `${alt.s.name}駅の逃げ道を見る`, attrs: { type: 'button' }, on: { click: () => selectStation(alt.s.code, true) } }),
        ]),
      )
    }
  }
  nodes.push(...useful.map(optionNode))
  replaceChildren(byId('options'), nodes)

  byId('others-box').hidden = others.length === 0
  byId('others-summary').textContent = `乗り換え駅へ行かない便（${others.length}）`
  replaceChildren(byId('others'), others.map(optionNode))
}

/** @param {string} code @param {boolean} [scroll] */
function selectStation(code, scroll = false) {
  state.station = code
  localStorage.setItem(KEY.station, code)
  void load().then(() => {
    if (scroll && state.tab === 'line') byId('detail').scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
}

// ---------------------------------------------------------------------------
// 降りる駅アラーム

const alarm = createAlarm({
  onEvent: ({ stage, missed, state: s }) => {
    const box = byId('alert')
    box.hidden = false
    box.className = stage === 1 ? 'alert soft' : 'alert'
    byId('alert-title').textContent = missed ? `${s.to.name}を過ぎていませんか？` : stage === 1 ? `次は ${s.to.name}` : `${s.to.name}です`
    byId('alert-text').textContent = missed
      ? `到着予定は ${clockOf(s.arrMs)} でした。`
      : stage === 1
        ? `${s.prev.name}を出ました。ドアの近くへ移動しましょう（${clockOf(s.arrMs)} 着予定）。`
        : '降りましょう。'
    const recovery = byId('alert-recovery')
    recovery.hidden = !missed
    recovery.textContent = recoveryTip(s.to.code)
    byId('alert-ok').textContent = stage === 1 && !missed ? 'わかった' : '降りた（アラームを止める）'
    byId('alert-ok').dataset['stage'] = missed ? '2' : String(stage)
  },
  onTick: (s, gps) => {
    const left = Math.max(0, Math.round((s.arrMs - Date.now()) / 1000))
    byId('armed-main').textContent = `${s.from.name} → ${s.to.name}（${clockOf(s.depMs)} 発・${clockOf(s.arrMs)} 着予定）`
    byId('armed-count').textContent = left > 0 ? `あと ${Math.floor(left / 60)}分${String(left % 60).padStart(2, '0')}秒` : '到着予定時刻です'
    byId('armed-sub').textContent =
      s.stage === 0 ? `${s.prev.name}を出たら（${clockOf(s.prevDepMs)}ごろ）お知らせします` : s.stage === 1 ? '次の駅で降ります' : '到着しました'
    byId('armed-gps').textContent = gps
  },
  onEnd: () => {
    byId('alert').hidden = true
    renderAlarmPane()
  },
})

/** 乗り過ごしたときの戻り方 @param {string} code */
function recoveryTip(code) {
  if (code === 'NT-02') {
    return '乗り過ごしたら: 終点の日暮里で JR 山手線・京浜東北線に乗り換えると、西日暮里まで 1 駅です。千代田線へは反対方向のライナーで 1 駅戻ってください。'
  }
  return '乗り過ごしたら: 次の駅で降りて、反対方向のライナーで戻ってください。'
}

function renderAlarmPane() {
  byId('alarm-setup').hidden = alarm.active
  byId('alarm-armed').hidden = !alarm.active
}

async function loadRuns() {
  const from = /** @type {HTMLSelectElement} */ (byId('al-from'))
  const to = /** @type {HTMLSelectElement} */ (byId('al-to'))
  fillStations(from, state.alFrom, '乗る駅を選ぶ')
  fillStations(to, state.alTo, '降りる駅を選ぶ')
  const list = byId('runs')
  if (!state.alFrom || !state.alTo) {
    replaceChildren(list, [el('li', { class: 'note', text: '乗る駅を選んでください。' })])
    return
  }
  if (state.alFrom === state.alTo) {
    replaceChildren(list, [el('li', { class: 'note', text: '乗る駅と降りる駅が同じです。' })])
    return
  }
  try {
    const res = await api(`/v1/liner?from=${state.alFrom}&to=${state.alTo}`)
    state.runs = res
    if (res.runs.length === 0) {
      replaceChildren(list, [el('li', { class: 'note', text: '今日このあとの列車はありません。' })])
      return
    }
    replaceChildren(
      list,
      res.runs.map((/** @type {any} */ r) =>
        el('li', {}, [
          el('div', {}, [
            el('div', { class: 't', text: `${r.depTime} 発 → ${res.to.name} ${r.arrTime} 着` }),
            el('div', { class: 'gone', text: r.inMin < 0 ? `${-r.inMin}分前に発車（乗っている列車ならこれ）` : r.inMin === 0 ? 'まもなく発車' : `${r.inMin}分後に発車` }),
          ]),
          el('button', {
            class: 'btn small',
            text: r.inMin <= 0 ? '乗っている' : 'これに乗る',
            attrs: { type: 'button' },
            on: { click: () => armRun(res, r) },
          }),
        ]),
      ),
    )
  } catch (err) {
    replaceChildren(list, [el('li', { class: 'empty', text: errorText(err) })])
  }
}

/** @param {any} res @param {any} r */
function armRun(res, r) {
  const base = res.serviceDayStartMs
  alarm.arm({
    train: r.train,
    depMs: base + r.dep * 60_000,
    arrMs: base + r.arr * 60_000,
    prevDepMs: base + r.prevDep * 60_000,
    from: res.from,
    to: res.to,
    prev: r.prevStation,
  })
  renderAlarmPane()
}

/** 行き先タブの「この列車で降りる駅アラーム」 @param {string} fromCode @param {string} toName */
function openAlarmFor(fromCode, toName) {
  state.alFrom = fromCode
  localStorage.setItem(KEY.alFrom, fromCode)
  const code = overview().find((s) => `${s.name}駅` === toName)?.code
  if (code) {
    state.alTo = code
    localStorage.setItem(KEY.alTo, code)
  }
  setTab('alarm')
}

// ---------------------------------------------------------------------------
// 読み込み

async function load() {
  const params = new URLSearchParams()
  if (state.station) params.set('station', state.station)
  if (state.to) params.set('to', state.to)
  if (state.demo) params.set('demo', 'stopped')
  const qs = params.toString()
  try {
    const res = await api(`/v1/now${qs ? `?${qs}` : ''}`)
    state.last = res
    byId('error').hidden = true
    renderStatus(res)
    fillStations(/** @type {HTMLSelectElement} */ (byId('from')), state.station, '駅を選ぶ')
    renderDestinations(res.destinations)
    renderTrip(res)
    renderLine(res.overview)
    renderDetail(res.station)
    byId('data-meta').textContent = `時刻表データ作成: ${res.data.generatedAt.slice(0, 10)}`
  } catch (err) {
    // 保存していた駅コードが無効になっていたら選び直しに戻す
    if (err instanceof ApiError && err.status === 404 && state.station) {
      state.station = null
      localStorage.removeItem(KEY.station)
      return load()
    }
    showError(errorText(err))
  }
}

/** 現在地からいちばん近い駅 @param {(code: string) => void} then */
function locate(then) {
  if (overview().length === 0) return
  if (!navigator.geolocation) return showError('この端末では現在地を取得できません。駅を一覧から選んでください。')
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords
      const dist = (/** @type {any} */ s) => Math.hypot(s.lat - latitude, (s.lon - longitude) * Math.cos((latitude * Math.PI) / 180))
      then([...overview()].sort((a, b) => dist(a) - dist(b))[0].code)
    },
    () => showError('現在地を取得できませんでした。駅を一覧から選んでください。'),
    { enableHighAccuracy: false, timeout: 8000, maximumAge: 60_000 },
  )
}

// ---------------------------------------------------------------------------
// イベント

for (const b of document.querySelectorAll('[data-tab]')) {
  b.addEventListener('click', () => setTab(/** @type {string} */ (b.getAttribute('data-tab'))))
}
for (const b of document.querySelectorAll('[data-locate]')) {
  b.addEventListener('click', () =>
    locate((code) => {
      if (state.tab === 'alarm') {
        state.alFrom = code
        localStorage.setItem(KEY.alFrom, code)
        void loadRuns()
      } else {
        selectStation(code, true)
      }
    }),
  )
}
for (const c of document.querySelectorAll('[data-demo]')) {
  const box = /** @type {HTMLInputElement} */ (c)
  box.checked = state.demo
  box.addEventListener('change', () => {
    state.demo = box.checked
    for (const other of document.querySelectorAll('[data-demo]')) /** @type {HTMLInputElement} */ (other).checked = state.demo
    void load()
  })
}
byId('from').addEventListener('change', (e) => {
  const v = /** @type {HTMLSelectElement} */ (e.target).value
  if (v) selectStation(v)
})
byId('dest-more').addEventListener('click', () => {
  state.destOpen = !state.destOpen
  if (state.last) renderDestinations(state.last.destinations)
})
byId('al-from').addEventListener('change', (e) => {
  state.alFrom = /** @type {HTMLSelectElement} */ (e.target).value || null
  if (state.alFrom) localStorage.setItem(KEY.alFrom, state.alFrom)
  void loadRuns()
})
byId('al-to').addEventListener('change', (e) => {
  state.alTo = /** @type {HTMLSelectElement} */ (e.target).value || DEFAULT_ALIGHT
  localStorage.setItem(KEY.alTo, state.alTo)
  void loadRuns()
})
byId('alarm-stop').addEventListener('click', () => alarm.stop())
byId('alarm-test').addEventListener('click', () => alarm.test())
byId('alert-ok').addEventListener('click', () => {
  if (byId('alert-ok').dataset['stage'] === '2') alarm.stop()
  else byId('alert').hidden = true
})
// 復元したアラームは、最初の操作で音を使えるようにする
document.addEventListener('pointerdown', () => alarm.active && alarm.unlockAudio(), { once: true })

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void load()
})
setInterval(() => {
  if (!document.hidden) void load()
}, POLL_MS)

// アラームが残っていれば（ページを開き直した場合）そのタブで再開する
if (alarm.restore()) state.tab = 'alarm'
renderAlarmPane()
void load().then(() => setTab(state.tab))

# 舎人したみちナビ（toneri-liner）

日暮里・舎人ライナーが止まったとき（強風・雪など）に、**いまいる駅から歩いて乗れるバス・都電**を示す Web アプリ。
enebular クラウド実行環境（ZIP / Node.js 22.x）で動く。公共交通オープンデータチャレンジ 2026 応募用。

画面は 3 つのタブ。上部に共通で運行状況（ODPT の運行情報＋気象庁アメダスの風・天気予報）を出す。

| タブ | 内容 |
| :--- | :--- |
| 行き先から | 出発駅と行き先（池袋・王子・北千住など）を選ぶと、早く着く順にバス・都電を出す。歩いて行ける範囲（2.5km）の隣の駅ののりばも候補にする。日暮里・西日暮里はライナーの次の列車も出す |
| 降りる駅アラーム | 乗っている列車を選ぶと、降りる駅の**ひとつ手前を出たところ**で音と振動で知らせ、到着直前にもう一度鳴らす。時刻表と現在地の早い方で鳴る。既定の降りる駅は西日暮里 |
| 駅ごと | 13 駅の「今から 60 分に乗り換え駅へ行ける便の数」と、駅ごとの次の便・都営バスの接近 |

URL で状態を指定して開ける: `?tab=trip&station=NT-08&to=池袋駅`、`?tab=alarm`、`?demo=1`（止まった想定の訓練表示）

### 利用者の声から入れたもの（2026-12-06）

- 「目的地から教えて欲しい」→ 行き先タブ。到着の目安 = 歩く時間 + 乗れる最初の便 + 所要時間（便の時刻表の中央値）
- 「西日暮里で降り忘れる」→ 降りる駅アラーム。乗り過ごしたときの戻り方（日暮里から JR で 1 駅）も出す

### 降りる駅アラームの制約（ブラウザの仕組み）

- 画面を消す・別のアプリに切り替えると JS が止まって鳴らない。Wake Lock で画面を消さないようにしている
- iPhone の Safari は振動に対応していない（音だけ）。音は利用者の操作の中でしか鳴らせないので、列車を選ぶボタンで準備する
- 実車での確認（GPS の精度・高架での鳴るタイミング）は未実施

## データ

| データ | 出どころ | 取り方 |
| :--- | :--- | :--- |
| ライナーの駅・時刻表・運行情報、都営バス（便ごとの時刻表を含む）、都電荒川線 | ODPT（東京都交通局・CC BY 4.0） | `api-public.odpt.org`。**キー不要** |
| 国際興業バス（西新井大師西より北の駅） | ODPT チャレンジ用 API | `ODPT_CHALLENGE_TOKEN` が必要。データ生成時だけ使う |
| 風の観測・天気予報 | 気象庁（アメダス・予報 JSON） | 実行時に取得 |

```bash
npm run data   # data/generated/escape.json を作る（数分かかる。公開 API の 429 を避けるため間隔を空けている）
```

- 生成物にはチャレンジ限定データが入るので**リポジトリに入れない**（.gitignore 済み）。`npm run build` は生成物が無いと失敗する
- 時刻表が変わったら `npm run data` をやり直して再デプロイする
- 実行時に ODPT のトークンは要らない。`ODPT_TOKEN`（通常の開発者トークン）を入れるとキー付き API に切り替わる

### 実データで分かっていること（2026-12-05 時点）

- 里48（都営バス）は全線でライナーの真下を走るが、**平日のみ・全線通しは 1 日数本**。代わりの足にはならない
- 土休日は 扇大橋・高野・谷在家・舎人公園・舎人 の近くに、ほかの鉄道駅へ行ける便がほぼ無い
- 国際興業バス 西11（西新井駅〜見沼代親水公園駅）は系統はあるが、**時刻表が ODPT に無い**ため出していない
- 東武バス・足立区コミュニティバスなど、ODPT に無い事業者は対象外
- ライナーの列車位置は ODPT で提供されていない（運行情報と時刻表のみ）
- 風の注意表示（10 m/s）は本アプリ独自の目安。交通局の運転規制値は未確認

## API

| | |
| :--- | :--- |
| `GET /v1/health` | 運用確認用 |
| `GET /v1/now?station=NT-08&to=池袋駅&demo=stopped` | 運行状況・全駅の概要・選んだ駅の次の便・行き先の候補と道順を 1 回で返す。画面は 30 秒ごとにこれだけを叩く |
| `GET /v1/liner?from=NT-08&to=NT-02` | 降りる駅アラーム用。5 分前に出た列車から 5 本（手前の駅の発車時刻と座標つき） |

中身のロジックは `src/escape/`（`next.ts`・`trip.ts`・`liner.ts`・`status.ts`・`time.ts` は純関数、外部取得は `live.ts` だけ）。アラームの判定は `web/src/alarm.js` の `dueStage`。
データストアは今のところ使っていない（雛形の層は残してある）。

## ローカル開発

```bash
npm install
cp .env.example .env

npm run dev:web    # 別ターミナル。web の監視ビルド
npm run dev        # http://localhost:8787
```

データストアは**ローカルで代替できない**（接続情報を実行環境が注入するため）。
`DATASTORE_MODE=memory` のときはインメモリ実装に切り替わる。永続化はされない。
通しの確認は `test/escape.test.ts`（手書きの小さなデータを差し込んだ統合テスト）で行う。

```bash
npm run typecheck && npm test
npm run build       # toneri-liner-function.zip ができる
```

## enebular へのデプロイ

初回だけコンソールでの作業がある。

1. コンソールでプロジェクトを作る → `ENEBULAR_PROJECT_ID`
2. コンソールでデータストアのテーブルを作る（キー名と型は `src/datastore/tables.ts` と一致させる）→ テーブル ID
3. `cp .env.deploy.example .env.deploy` して 1・2 の値とアクセスキーを入れる
4. `npm run enebular:init` — ZIP を作ってファイルアセットを登録し、`ENEBULAR_FILE_ASSET_ID` を書き戻す
5. コンソールでクラウド実行環境を作る（名称 / 「ZIPファイルアーカイブのデプロイ」をオン / ランタイム Node.js 22.x / アーキテクチャは既定の x86_64）→ `ENEBULAR_CLOUD_ID`。アセットを選ぶ欄は無い（ZIP は `enebular:deploy` が結びつける）
6. `npm run enebular:config` — HTTP トリガー・タイムアウト・`connectDataStore`・環境変数を一括設定
7. トリガー URL を `ENEBULAR_HTTP_TRIGGER_URL` に入れる

以降は `npm run enebular:deploy` だけ。ビルド → 差し替え → デプロイ → バージョン記録 →
スモークテスト（`/v1/health` の `commit` が今回のビルドと一致するか）まで通す。

```bash
npm run enebular:check              # 設定の確認（値はマスク表示）
npm run enebular:deploy --dry-run   # enebular を呼ばずに手順だけ確認
npm run enebular:smoke              # デプロイ済みの環境を確認
```

> `.env.deploy` には API キーが入るのでコミットしない。
> `FN_*` は関数の環境変数になる（`FN_` を外して送られる）。**送った内容で置き換わる**ので、
> `FN_*` を消すと実行環境からもそのキーが消える。

## 増やすときの手順

| やること | 触るファイル |
| :--- | :--- |
| API を足す | `src/routes/` に 1 本足し、`src/routes/index.ts` でマウント |
| 画面を足す | `web/public/*.html` / `web/build.mjs` の entries / `src/static.ts` の `STATIC_ASSET_NAMES` / `build.mjs` の `STATIC_ASSETS` / `src/routes/static-routes.ts` |
| テーブルを足す | `src/datastore/tables.ts` / `.env.example` / `.env.deploy.example` / `deploy.mjs` の `REQUIRED_FN`。リポジトリは `src/datastore/items-repo.ts` を写す |
| 環境変数を足す | `src/config.ts`（モードに応じた必須はコードで持つ） / `.env.example` / `.env.deploy.example` |

設計の理由と落とし穴は `enebular-app` スキルの `references/` にある。
`test/app.test.ts` は enebular 固有の挙動を固定しているので消さない。

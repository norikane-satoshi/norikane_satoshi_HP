# HP の Notion 読み取りと検証結果

比較元は `1a66714e`。2026年12月13日（JST）に、HP 内の Notion SDK 呼び出しと直接の HTTP 呼び出しを調べた。回数は Notion の API リクエスト数で、SDK の障害時の再試行、Google、予約 DB、ブラウザから HP への通信を含まない。API キーの個数や課金額は測定対象外。

## IB_仕事

[予定の取得と判定](../src/lib/chatbot/server/notion-work-schedule-busy.ts)では、1 回の検索で 100 行ずつ最後のページまで読む。A は従来の指定終了日時までのページ数、S は変更後の共通期間を読むページ数。どちらも空なら 1 回。下表は認証等を満たし、上位のキャッシュも空のときの 1 表示または 1 検索あたり。S は初回と再取得で異なる。

| 入口と呼び出し元 | 切り出す範囲・タイミング | 変更前 → 変更後 | 共通期間の再利用時 |
|---|---|---|---|
| [予約](../src/app/(ja)/booking/page.tsx) | ログイン後の初期表示。サーバーの前月初から翌々月初の手前まで。NG のみ | A → S | 0 |
| [LINE 予約](../src/app/(ja)/line/booking/page.tsx) | 同じ 3 か月の NG と仮 | 2A → S | 0 |
| [free-busy](../src/app/api/calendar/free-busy/route.ts) | 指定した開始から終了の直前。月移動や隣接範囲の先読みで不足分を要求するたび | NG のみ A、仮込み 2A → S | 0。refresh は再取得 |
| [公開カレンダー](../src/lib/booking/server/public-availability.ts) | 表示月の月初を含む日曜から月末を含む土曜まで。NG と仮 | 2A → S | 0 |
| [チャットの月選択](../src/app/api/chatbot/booking-candidates/route.ts) | 指定月初から現在の 9 週間後まで。NG と仮 | 2A → S | 0 |
| [会話中の候補検索](../src/lib/chatbot/server/availability-finder.ts) | 初回候補を出すとき。今日と希望開始日の遅い方から現在の 8 週間後までが既定 | 2A → S | 0 |
| [打ち合わせ枠](../src/app/api/booking/meeting-slots/route.ts) | 明日から 30 日間。自宅の仕込みを除外。打ち合わせとの重複は別途 Google で判定 | A → S | 0 |
| [作業日の衝突確認](../src/lib/booking/server/requested-date-conflict.ts)・[打ち合わせ確定前](../src/lib/booking/server/meeting-slots.ts) | 作成・変更時。希望日の最初から最後まで、または明日から 30 日間 | A → S | 毎回再取得 |

従来も NG は同じ期間なら 120 秒間再利用できた。仮と打ち合わせ枠は毎回読み直していた。変更後は JST の前々月初から 4 か月後の月初直前までの 6 か月を同じプロセス内で共有する。範囲外は指定期間で取得する。実施予定日・名前・タスク種別・文脈・gcal_event_id の 5 列に絞り、同時実行中の読み取りも共有する。失敗した取得結果は保持しない。

**鮮度**　表示用の仮・打ち合わせ枠にも最大 120 秒の反映待ちが生じる。予約 DB のキャンセルは Notion の結果を使うたびに再照合する。[free-busy の既存の応答キャッシュ](../src/lib/booking/server/calendar-free-busy/free-busy.ts)（15 秒、古い値で応答しながら再取得する期間 60 秒）は別に働く。確定前の検査は表示用の結果を使い回さない。

### 長期予定を落とさないための条件

Notion の[日付プロパティ](https://developers.notion.com/reference/page-property-values)は start と任意の end を持つ。[公式フィルター仕様](https://developers.notion.com/reference/filter-data-source-entries)には on_or_after と on_or_before があり、時刻指定はミリ秒精度、タイムゾーン省略時は UTC。範囲の end を下限と比較できる保証や、end を選ぶ指定は記載されていない。開始日だけの下限や一律の遡及日数では、古くから続く予定を除外しうる。

1. 新規プロセスなどで対象期間の開始以前を確認した記録がないときは、従来と同じく終了日時までを下限なしで一度読む。共通期間の終了日が元の指定より先なら、単独の初回は取得ページ数が増えることもある。
2. 次回は、期間の開始とその期間に重なった最古の開始日の早い方を記録して使う。終了日時までの行のうち、この下限以降に始まる行 **または** 前回の取得開始以降に編集された行を読む。日付型と時刻の境界にはそれぞれ 1 日の余裕を持たせた。[ページの last_edited_time](https://developers.notion.com/reference/page) で過去の行の延長や追加を拾う。結果は毎回作り直すため、削除済みの行を持ち越さない。
3. 必要な列だけを [filter_properties](https://developers.notion.com/reference/query-a-data-source) で指定する。最終判定は従来どおり開始が要求終了より前、終了が要求開始より後。日付型の最終日は含め、JST 翌 0 時は含めない。

### 同じ入力での比較

IB_仕事から読み取った 215 行をメモリ上で固定し、元の実装と変更後に同じ順で渡した。上限を開始日で判定し 100 行ずつ返す再生試験で、Google と予約 DB は分離した。顧客データはテストに保存していない。

| 同一プロセスで 120 秒以内に順次表示 | 変更前 | 変更後 | 比較結果 |
|---|---:|---:|---|
| LINE 予約（11〜1月） | 6 | 3 | NG 区間・仮の日付が一致 |
| 公開カレンダー（12月） | 4 | 0 | 月全体が一致 |
| チャット（12月起点） | 6 | 0 | 候補・NG・仮が一致 |
| 打ち合わせ（12月14日から30日間） | 3 | 0 | 日別の空き枠が一致 |
| 合計 | 19 | 3 | 4 経路とも一致 |

別途、変更後の SDK から Notion に実際に問い合わせた結果は、初回 3 回・215 行、再利用 0 回、強制再取得 2 回・107 行で、判定結果は一致した。本番の別インスタンス間では共有できず、19 → 3 はアクセス順を固定した例。公開 API の応答時間は未測定。

[4 経路の同値試験](../tests/unit/booking/notion-calendar-parity.test.ts)は変更前と変更後の両方で同じ期待値を確認した。[再取得試験](../src/lib/chatbot/server/notion-work-schedule-busy.test.ts)では長期予定の追加・延長・削除、並行取得、障害後の再試行、[確定前の試験](../tests/unit/booking/meeting-slots-cache.test.ts)では表示と作成・変更の使い分けを確認した。

## ノート・作品・チャット知識

[ノート取得](../src/lib/notion/server/fetch-note.ts)の一覧 L は HP 公開かつ slug あり、記事 D は公開かつ slug 一致、公開状態 U は公開・非公開を問わず slug 一致。各検索は 100 行ずつ最大 10 ページ、日本語の判定は取得後。本文 B は子を持つブロックごとに 100 件ずつ最大 50 ページ、深さ 0〜4 の合計。以下は既存の Next.js キャッシュが空のときの回数。該当キャッシュが有効なら 0 回。

| 入口 | いつ・どこまで | 変更前 → 変更後 |
|---|---|---|
| [トップ](../src/app/(ja)/page.tsx)・[サイトマップ](../src/app/sitemap.ts)・[記事の静的パス生成](../src/app/(ja)/notes/[slug]/page.tsx) | 生成・再生成時に各 1 回、公開一覧 | L → L |
| [公開記事](../src/app/(ja)/notes/[slug]/page.tsx) | メタデータと本文が同時に記事を要求。関連記事用に一覧も取得 | L + 1〜2 組の (D+B) → L+D+B |
| 同ページで公開記事なし | メタデータと本文が公開状態を確認 | L + 1〜2 組の (D+U) → L+D+U |
| [多言語ページ](../src/lib/i18n/documents.tsx) | トップは一覧、記事は原文の取得と記事表示。[Proxy](../src/proxy.ts) の記事存在確認は別に一覧を最大 1 回 | トップ L → L、記事は上記公開記事と同じ。Proxy L → L |
| 作品単体・[再生成の通知](../src/app/api/revalidate/route.ts) | 作品用の直接検索なし。通知はパスと notes タグを無効化 | 0 → 0 |
| 通常のチャット知識参照 | 保存済みスナップショットまたは静的データ。予約候補検索は前表 | 0 → 0 |
| [署名付き同期](../src/app/api/chatbot/knowledge/notion-sync/route.ts) | [同期処理](../src/lib/chatbot/server/notion-knowledge-sync.ts)で管理ページを読み、未登録ページの通知ならそこで終了。対象なら全参照先を再帰取得。各親 100 件ずつ最大 50 ページ、ノートは公開情報も 1 回取得 | 従来は参照ごと（管理ページ自身のサイト規則を除く）。変更後は同期 1 回内で各親とノート情報を ID ごとに 1 回。管理ページと同一ノートの 2 節が各 1 ページなら 5 → 3 |

[記事テスト](../tests/unit/notes/fetch-note.test.ts)では同じ描画中の重複取得を確認した。新たにまとめるのは同一描画内の同じ slug の要求。既存の notes タグによる再生成は維持している。実際の公開一覧 2 行で、名前・slug・言語・HP公開の 4 列の一致を確認した。SDK 応答を JSON 化したサイズは 10,025 → 3,227 バイト。[知識同期テスト](../tests/unit/chatbot/server/notion-knowledge-sync.test.ts)では取得内容を共有しても各節を別々に抽出できることを確認した。

## 図版の手動スクリプト

画面表示ではすべて 0 回。実行時の R は対象ページ直下をカーソルの最後まで読む回数。ページ送り数が変わる場合は各走査の R を合算する。

| 実行箇所 | 読み取りの変更前 → 変更後 | 変更のない書き込み |
|---|---|---|
| [insert-marker](../scripts/diagrams/insert-marker.mjs) | R → R | 必要なら追加 1 回 |
| [insert-preview](../scripts/diagrams/insert-preview.mjs) | R → R | 挿入時にアップロード作成・送信・追加の 3 回 |
| [sync-preview](../scripts/diagrams/sync-preview.mjs) | 1 ページに N 図、実更新 M 図なら (N+2)R → (1+M)R。試行のみなら R | 更新ごとに上記 3 回と旧画像数分のアーカイブ |

[図版テスト](../tests/unit/notes/sync-preview.test.ts)は通信を模擬し、試行・スキップ・更新後の読み直しと最終件数を確認した。外部への書き込みは実行していない。

## 動作確認

- `pnpm lint --max-warnings=0`、`pnpm typecheck`、`pnpm build` に合格。ビルドはローカルの検証用 DB を使用。
- `pnpm test:unit` 2,053 件に加え、既定で無効な SQLite 連携 12 件を同じ検証用 DB で別途実行し、全 2,065 件に合格。
- Playwright で booking、calendar-loading、chatbot-root-entry の 24 件に合格。ローカルの Chrome と専用 SQLite を使用し、外部書き込みと自動マイグレーションを無効にした。

# StockInsider #396｜投資癮來源 QA

**驗收未完成，維持現有 Hub 狀態。** EP356 私人音訊取樣可重現，候選與公開證據仍無實際投影。驗收範圍依 #396、父規格、PR #384 與 OpenSpec 定義。[卡片](https://github.com/Kaichen9527/stockinsider/issues/396) · [來源留言](https://github.com/Kaichen9527/stockinsider/issues/396#issuecomment-7166360851) · [父規格](https://github.com/Kaichen9527/stockinsider/issues/385) · [PR #384](https://github.com/Kaichen9527/stockinsider/pull/384)

| 驗收項目 | 結果 |
| --- | --- |
| Podcast 真實音訊與時間碼 | 55,264,154 bytes，整集 1,726.876813 秒。由原檔重切 360–570 秒，解碼後的 PCM SHA-256 與既有 WAV 完全相符。WAV、ASR 與私人分析收據各自的雜湊也與已記錄版本一致。既有複核的兩組時間 368.26–398.82、509.88–538.34 秒都對上 ASR 邊界。這次重新核對音訊切點與 ASR 時軸，沿用原先的評論內容複核。 |
| 節目正文產生候選與證據 | 125 段、末段 566.7 秒、1,987 筆名冊、0 個明示代號定位、0 筆候選寫入。實跑資料符合去敏收據。整集其餘時段與可公開的真實候選尚待驗收。T05 EP717 也重放，結果 2,348 段、0 個定位。 |
| 作者文章 | 外接碟收據保留 2026-06-02 原始發表時間與 20 段正文統計。GitHub 另有 CMoney 公開截段佐證，收錄與衍生使用權及來源到候選的產品流程仍缺驗收。 |
| App、PressPlay 與會員內容 | 個別供應、使用授權及端到端結果均待取得。#387 在查驗時仍為 OPEN。 |

## 重現與回歸

使用 Node 22.23.3。QA 分支從 `41f2415f6` 快轉至 Builder 的 `de4bf4b07`，包含其 T05 前置提交 `ccd842bd8`。逐筆檢查卡片提交與 QA 變更。專案工作樹未配置 `.claude/agents` 或 `.codex/agents` 檢查員。iOS QA 查核範圍後結束，第三方 App 權限仍獨立待驗。

```bash
export PATH="$HOME/.nvm/versions/node/v22.23.3/bin:$PATH"
v='/Volumes/1TB_MacBook/04 StockInsider/private-source-validation/2026-11-25-source-replay'
r='/Volumes/1TB_MacBook/04 StockInsider/official-close-evidence/2026-11-24-Mac-143819'
node --experimental-strip-types web/scripts/replay-podcast-private-transcript.mjs \
  "$v/wealtholic-private-clip-transcript.json" "$r/twse_quotes.csv" "$r/tpex_quotes.csv"
ffmpeg -v error -ss 360 -i "$v/wealtholic-private-episode.mp3" -t 210 -ac 1 -ar 16000 -f hash -hash sha256 -
ffmpeg -v error -i "$v/wealtholic-private-clip.wav" -f hash -hash sha256 -
node --experimental-strip-types --test web/scripts/replay-podcast-private-transcript.test.mjs web/src/lib/podcast-public-evidence.test.ts
(cd web && npm run lint -- scripts/replay-podcast-private-transcript.mjs scripts/replay-podcast-private-transcript.test.mjs)
(cd web && npm run build)
openspec validate stockinsider-vnext-20 --strict
git diff --check 41f2415f6
```

- 目標測試 `12 pass, 0 fail`。Lint 與 production build 皆通過，92 個靜態頁面完成。差異掃描發現 0 個憑證格式命中與 0 個 `.env` 或原始音訊／逐字稿路徑。暫存均在外接碟，工作樹與 QA 產物目錄均無單一檔案超過 100 MB。
- 瀏覽器使用本機 `127.0.0.1:3426` 與合成資料 bridge `3427`。Playwright `--config playwright.launch-ranking.config.ts --grep 'real Home/stock route'` 預熱後 2/2。首次詳細頁冷編譯請求為 5.2 秒、HTTP 200，超過斷言的 5 秒。Playwright `--config playwright.launch-citation.config.ts --grep 'licensed attribution|closed queries'` 4/4，公開讀取 200，非法參數按預期回 400 且不觸發 RPC。
- 桌機和行動版皆實際點入個股、查看公開來源、切換到未入池來源候選並返回首頁。兩個版型均錄得 0 個 Console Error、Page Error、失敗請求與瀏覽器 HTTP 4xx／5xx。候選頁顯示來源完整性仍待確認。
- OpenSpec 嚴格驗證回傳 1。`research-admission/spec.md: No delta sections found` 與 `Change must have at least one delta` 可在 `41f2415f6` 的 OpenSpec 副本重現。

### 收據輸出缺陷

原版僅檢查 `https://` 字首，會將 URL 的帳密、查詢值及片段原樣寫到收據。以下使用合成資料，於 Builder 提交輸出 `true`，修補後輸出 `false`。

```bash
node --experimental-strip-types --input-type=module -e '
  import {replayTranscript} from "./web/scripts/replay-podcast-private-transcript.mjs";
  const receipt = replayTranscript({source:"https://example.com/episode?credential=SYNTHETIC_QA",
    segments:[{startSeconds:360,endSeconds:361,text:"fixture"}]}, Buffer.from("{}"), ["date,code\n1,2330\n"]);
  console.log(JSON.stringify(receipt).includes("SYNTHETIC_QA"));
'
```

收據現排除上述 URL 資料、驗證分集欄位與 SHA-256，並把 RSS 的 GMT 發布時間正規化為 ISO UTC。無效 JSON 只回 `transcript_json_invalid`，stdout 為空，stderr 無私有樣本文字。

本機 build、測試、伺服器日誌及瀏覽器截圖位於 `/Volumes/1TB_MacBook/04 StockInsider/offloaded/qa-396/`。

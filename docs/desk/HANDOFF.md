# 研究台（desk）交接檔

建立日期：2026-12-07　分支：`desk/main`（從 `41f2415f6` 切出）　規格：`openspec/changes/private-research-desk-v1/`

> 這個 repo 是公開的。本檔只放決定、卡片與路徑，不放任何帳密、原文、Cookie 或報告內容。

## 一句話現況

舊的「強勢發動雷達」發版線凍結。新主線「研究台」只在使用者的 Mac 上跑，流程是：大盤曝險 → 已發動股票 → 定錨式估值（上檔 ≥ 15%）→ 技術面與籌碼排序 → AI 多角色辯論否決 → Top 10。截至本檔建立，**研究台還沒有任何程式**，只有規格與 22 張卡。

## 為什麼重來

- 雷達線 20 張議題只關 2 張；首版 #404 HOLD；#412 精確審查 FAIL（2 個 P1）；約 40 張草稿 PR 無一進 main；從未發出真榜單。
- 根因是把自用研究工具當公開產品發版，每一步都卡審查與授權閘門。
- 榜單分數不含估值；TradingAgents 從未被評估；MACD 只存在單一預覽頁。

## 已確認的決定（使用者，2026-12-07）

1. 研究台只在本機自用、不公開、不過發版閘門；仍在 StockInsider 同一個 repo。
2. 來源：Telegram 公開頁（股癌、John、定錨頻道）、PTT、定錨會員文章（用使用者自己登入的瀏覽器）、股市爆料同學會、麻紗宅在家（優先調研）；Podcast 逐字稿最後做。使用者承擔會員條款風險。
3. 入口採「已發動才分析」：近 10 個交易日至少 1 根漲停，或放量突破近 25 日高（量 ≥ 50 日均量 1.4 倍），且 20 日均成交額 ≥ 5,000 萬。來源提到但未發動的進觀察名單。
4. 估值基準情境上檔 ≥ 15% 才晉級；算不出估值的列「純動能候補」，不進 Top 10。
5. 另設「便宜價值」分頁，不受已發動門檻限制。
6. 辯論用訂閱額度的 CLI（`claude -p`、`codex exec`）仿作 TradingAgents；只辯論決選最多 12 檔；一律手動觸發；頁面標示辯論日期與每個模型的用量。
7. 報告：本機私人頁面 `/desk` 加 Markdown；每交易日收盤後由 Mac 排程自動跑（排程不呼叫 AI）。
8. 排程檔只產生，由使用者自己安裝。

產出是依規則算出的研究訊號，不是個人化投資建議；範圍不含下單與持倉。

## 資料與路徑

| 內容 | 位置 |
|---|---|
| 程式（新） | `web/src/lib/desk/**`、`web/src/app/desk/**`、`scripts/desk/**` |
| 私人資料 | `DESK_DATA_DIR`，預設 `/Volumes/1TB_MacBook/04 StockInsider/desk/` |
| 登入狀態 | `~/.stockinsider-desk/`（內建碟） |
| 門檻 | `web/src/lib/desk/core/policy.ts`（單一檔案） |
| 開發工作樹 | `/Volumes/1TB_MacBook/04 StockInsider/worktrees/desk-main` |
| 乾淨 clone | `~/Developer/stockinsider`（不在 iCloud；Desktop 資料夾是過期檢出，不要動） |
| 定錨估值方法稽核（歷史） | `git show 93e44475:.agent/reports/2026-09-06-investanchors-method-audit.md` |

## 硬規則

- 研究台程式不得 import `vnext/runtime.ts`、`source-policy.ts`、`opportunity-v3/**`；需要的純函式複製進 `desk/core/`。測試會掃 import。
- `DESK_DATA_DIR` 若落在 git 工作樹內，指令直接報錯。
- 排程的每日跑不得呼叫任何 AI CLI。
- 不執行 `scripts/local-live-up.sh`、`db:*:apply`、`backup:*`、`deployment/vps/*.sh`（會寫正式資料）。
- 不改 `.env*`；不直接推 main；非瑣碎變更走分支與 PR。
- 每張卡開工前核對 `ownedPaths`，卡與卡之間互不重疊。

## 可重用的既有模組（只取純函式）

`market-evidence.ts`（`deriveMarketEvidence`）、`tw-market.ts` 與 `taiwan-data-provider.ts`（官方資料解析）、`vnext/launch-patterns.ts`、`technical-indicator-adapter.ts`、`technical-features-v2.ts`、`indicatorts`（已含 `macd`、`kdj`、`stoch`）、`candidate-valuation.ts`、`valuation-engine-v2.ts`、`forward-earnings-bridge.ts`、`finmind-financial-fallback.ts`、`research-v2.ts` 的 `scrapeTelegram` 與 `getSymbolAliases`、`ptt-article-parser.ts`、`vnext/launch-outcomes.ts`。

## 必須帶進驗收的兩個已知 bug（#412 審查）

- P1-1：守穩（突破後 1–5 日守住突破價）的分數從不計入 → STOCK-504。
- P1-2：來源新鮮度與催化窗口判斷顛倒（14 個月前的貼文能進、3 個月後的催化被丟）→ STOCK-505。

## 卡片（22 張新卡，Hub 專案 `stockinsider`）

STOCK-500 首跑筆記（人工）、501 骨架、502 全市場資料、503 大盤判斷、504 已發動掃描、505 Telegram、506 PTT、507 定錨讀取器、508 定錨真實登入（人工）、509 同學會調研、510 麻紗調研、511 定錨式估值、512 技術與籌碼、513 漏斗 Top 10、514 便宜價值、515 辯論調研、516 辯論（人工確認後）、517 `/desk` 頁面、518 每日排程、519 成效追蹤、520 Podcast、521 兩個交易日驗收（人工）。依賴與驗收條件以看板與 `tasks.md` 為準。

## 舊卡處理

- 吸收進新卡：#391→502、504；#392→511；#393→512、513；#394→519；#395→518；#388→507、508；#389→506；#399→505；#390、#396、#397→505、520；#400→509；#398→510。
- 暫緩：STOCK-405A、STOCK-406、#405、#404、#403、#387。#405 卡上「來源使用權利」已由決定 2 回答，「觀察兩個真實交易日」移到 STOCK-521。
- 保留：#386、#401、#402。草稿 PR 與 GitHub 議題不關不改。

## 使用者要處理的事（human_gate）

- STOCK-500：在 Claude 桌面對話中首跑，確認方向。
- STOCK-508：自己登入定錨一次。
- STOCK-516：看完 STOCK-515 的試跑結果，確認辯論角色與模型。
- STOCK-518 完成後：自己安裝 launchd 排程。
- STOCK-521：連續兩個真實交易日檢查報告。

## 外部參考

- TradingAgents（Apache-2.0）：https://github.com/TauricResearch/TradingAgents
- FinMind（台股資料，fallback）：https://github.com/FinMind/FinMind
- twstock：https://github.com/mlouielu/twstock
- TWSE MCP Server：https://github.com/twjackysu/TWSEMCPServer
- 台股籌碼小工具 twchips：https://github.com/catcat222222/twchips

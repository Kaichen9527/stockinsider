# 研究台：全市場日資料與 250 日回補（STOCK-502）

> 公開 repo：本檔只寫結構與指令，不放資料內容。資料只落在 `DESK_DATA_DIR`（預設 `/Volumes/1TB_MacBook/04 StockInsider/desk/`）。

## 指令

```bash
npm run desk -- ingest                    # 最近交易日 + 回補 250 個交易日；已完成的日子直接略過
npm run desk -- ingest --days 1           # 只補最近一個交易日
npm run desk -- ingest --max-requests 300 # 分段跑，下次執行從斷點續跑
npm run desk -- ingest status             # 不連網，列出各資料集檔數、缺口、日期範圍
```

其他選項：`--end YYYY-MM-DD`、`--datasets prices,limits,...`、`--boards TWSE,TPEx`、`--no-retry-gaps`、`--retry-fallback`、`--quiet`。

## 資料集與官方來源（皆不需 token）

| 資料集 | 上市（TWSE） | 上櫃（TPEx） | 粒度 |
|---|---|---|---|
| `prices` 日價量 | `MI_INDEX?type=ALLBUT0999` | `afterTrading/otc?type=EW` | 每日 |
| `limits` 官方漲跌停價（當日適用） | `variation/TWT84U` | 前一交易日行情的「次日漲停／跌停價」（`official_derived`） | 每日 |
| `institutional` 三大法人 | `fund/T86` | `insti/dailyTrade` | 每日 |
| `margin` 融資融券（張） | `marginTrading/MI_MARGN`（含全市場合計） | `margin/balance` | 每日 |
| `valuation` 本益比／淨值比／殖利率 | `afterTrading/BWIBBU_d` | `afterTrading/peQryDate` | 每日 |
| `index` 加權／櫃買指數 OHLC | `TAIEX/MI_5MINS_HIST` | `indexInfo/inx` | 每月 |
| `disposition` 處置 | `announcement/punish` | `bulletin/disposal` | 每月 |
| `suspension` 暫停交易 | `afterTrading/TWTAWU` | OpenAPI `tpex_spendi_history`（只有當年度） | 每月／當年快照 |
| 交易日曆 | `holidaySchedule?date=YYYY0101` | — | 每年 |

只保留四碼普通股代號（`[1-9]\d{3}`）；ETF、權證、債券不收。

## 檔案配置

```
market/daily/<dataset>/<TWSE|TPEx>/<YYYY>/<YYYY-MM-DD>.json
market/monthly/<index|disposition|suspension>/<TWSE|TPEx>/<YYYY-MM>.json
market/calendar/TWSE/<YYYY>.json
market/runs/<時間戳>-ingest.json        # 每次執行的請求數、各資料集結果、缺口清單
```

每個檔案都標 `provider`（twse / tpex / finmind）、`authority`（official_primary / official_derived / finmind_fallback）、`sourceUrl`、回應 SHA-256 與每次嘗試紀錄。

## 規則

- **續跑、不重複**：一天一個檔案、原子寫入；`complete` 與 `no_session` 的日子下次不再發請求。
- **限速**：每個主機一條序列；TWSE 間隔 3.2 秒、TPEx 2.2 秒；網路錯誤／5xx／HTML 擋頁重試 2 次（5 s、30 s）；同主機連續 3 次被擋就停該主機，下次續跑。
- **缺料不補假值**：取不到的資料日寫成 `status: "gap"`、`rows: []`，附原因（`official_blocked`、`official_not_yet_published`、`official_session_mismatch`…）與嘗試紀錄；下次執行自動重試。交易所回覆的日期與請求不符時一律當缺口，不會存到錯的日期。
- **休市**：官方行事曆的休市日不在回補窗內；排定交易日但 TWSE 回覆「沒有符合條件的資料」且已過 2 天，視為臨時休市（如颱風），上市與上櫃所有資料集都記為 `no_session` 並說明（上櫃先抓到的空表缺口在同一次執行結束時改判為 `no_session`，不會變成永久重試的缺口）；下次執行起該日退出交易日曆。
- **同一次執行不重抓**：某資料日在本次已嘗試過（例如為了推導上櫃漲跌停價先抓了前一日行情），之後的同日任務直接略過。
- **FinMind 只當後備**：官方路線失敗（非「官方說沒資料」）才嘗試；全市場單日查詢需要付費等級，未設 `FINMIND_API_TOKEN` 時不發請求，記為 `not_configured`。採用時標 `provider: finmind`、`authority: finmind_fallback`、`upstream: twse|tpex`；token 只放在 Authorization header，不寫入網址、檔案或日誌。`--retry-fallback` 會重試官方路線取代後備資料。

## 已知覆蓋缺口

- TPEx 暫停交易只有當年度官方歷史（`coverageFrom`）；更早的上櫃停牌在報表中顯示為缺口。
- 回補窗最早一天的 TPEx 漲跌停價需要前一交易日行情，會多抓一天上櫃行情。
- 讀取端：`loadMarketCalendar`、`loadDispositionEvents`、`loadSuspensionEvents`、`tradingStatusOn`、`summarizeMarketData`（`web/src/lib/desk/core/market/read.ts`）。

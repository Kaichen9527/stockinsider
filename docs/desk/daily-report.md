# 每日報告與漏斗（STOCK-513）

```bash
npm run desk -- run [--date YYYY-MM-DD] [--offline] [--sources telegram,investanchors,podcast|all]
```

依序：行情補抓（`ingest`，只抓缺的日子；`--offline` 跳過）→ 來源同步（只跑 `--sources` 指定的；不指定就用已存的提及）→ 大盤曝險 → 已發動掃描 → 定錨式估值 → 技術與籌碼排序 → 便宜價值 → 合成報告。

輸出（都在 `DESK_DATA_DIR`，不進 repo）：

- `reports/<交易日>/report.json`：大盤結論、Top 10、觀察名單、純動能候補、便宜價值、來源健康、漏斗各關人數、各關排除數、進退榜、輸入日期與政策版本、資料缺口。
- `reports/<交易日>/report.md`：同內容的可讀版。
- `reports/<交易日>/snapshot.json`：當日 Top 10 成員（含進榜日 `since`）、進榜、退榜（`exitedOn`、`failedGate`、原因）。

各步驟原本的輸出（`market/regime/exposure/`、`scan/launched/`、`valuation/`、`timing/`、`cheap-value/`）照舊寫入。

## 排序與名額

- 只有通過全部關卡的股票才排序：已發動 → 估值算得出 → 基準上檔 ≥ 門檻 → 技術面歷史足夠 → 可交易（非處置、停牌、當日有成交）。
- 順序：時機分高到低 → 基準上檔高到低 → 代號小到大。取前 `funnel.topN`（10）檔。
- 不足 10 檔就只列通過的，`shortfall` 寫出各關排除數，不補位。
- 估值算不出（`valuation: null`）列「純動能候補」，不進 Top 10。
- 大盤 `cash`：Top 10 照算，每檔與標題都標「僅供參考」，報告最前面有「不建議新增部位」。
- 大盤步驟或便宜價值步驟失敗：報告照寫，缺的部分標成資料缺口。已發動、估值、排序任一步失敗：整個 `run` 失敗、不寫報告。

## 快照與進退榜

- 與「交易日之前最近一份快照」比，同一天重跑結果相同。報告的 `previousDate` 記錄比對的是哪一天；沒有更早的快照時為 `null`，`report.md` 標明「首份快照」，今日在榜者皆記為進榜。
- 續留者保留最初進榜日；新進者 `since` = 當日。
- 退榜者記錄退榜日與第一個沒過的關卡：`launched`、`valuation`、`valuation_gate`、`timing`、`tradable`，或 `rank`（通過全部關卡但排在名額外）。

## 政策檔

門檻只在 `web/src/lib/desk/core/policy.ts`。改值要同時升 `DESK_POLICY_VERSION`（`policy.test.ts` 釘住內容指紋，不升版測試會失敗）。下一次 `run` 會重算所有步驟並套用新值；報告記錄政策版本與實際套用的門檻（`thresholds`）。若某步驟文件的政策版本和報告不同，會列成 `policy/<步驟>` 缺口。

本卡新增 `funnel.sourceHealthMaxAgeDays`（2 天）：來源最後一次同步超過此天數，來源健康標「過期」。政策升為 `desk-policy-v1.7.0`。

## 來源健康

讀各來源最後一次同步存下的健康行（`sources/<來源>/health.json`）。從未同步的來源、尚未接上的 PTT（STOCK-506）都明列為失敗，不留空白。

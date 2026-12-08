# 已發動掃描（STOCK-504）

```bash
npm run desk -- launched [--date YYYY-MM-DD]
```

只讀 `DESK_DATA_DIR` 裡已存的資料，不發網路請求。先跑 `ingest`（行情）和 `sources`（提及）。當日任一市場的行情或漲跌停未入庫就直接報錯，不做半套掃描。

輸出：`scan/launched/<日期>.json` 與 `.md`。

## 規則（門檻都在 `core/policy.ts`）

- 觸發：近 10 個交易日內官方漲停收盤，或收盤高於前 25 根高點且量 ≥ 前 50 根均量 1.4 倍。
- 流動性：近 20 個交易日均成交額 ≥ 5,000 萬（無成交日算 0）。
- `trigger` 是窗內最早的一次；`triggers` 保留全部。
- 守穩分：某次放量突破之後 1–5 根的收盤都不低於突破價，得 20 分。
- 突破價（`breakout`）：窗內最早且至今未跌破的那一次；都跌破則取最近一次。
- 等待標記：`wait: above_ma20`（逾 15%）、`wait: above_breakout`（逾 10%）、`wait: locked_limit_up`（開高低收都在漲停價）。仍可入榜。
- 不進 Top 10（`top10Eligible: false`）：處置、停牌、當日無成交。已公告但尚未開始的處置只加註記。

## 價格基準

官方行情未還原。某日官方參考價（上櫃用漲跌停價推得）和前收不同時，更早的 K 線按比例調整；調整幅度 ≥ 25% 時（分割、減資）成交股數一併換算。收盤落在官方漲跌停之外時，只用跳價日之後的資料。

已知限制：現金增資除權日的漲跌停不對稱，這類日子不做還原，之後幾天的突破判斷偏保守。

## 觀察名單

來源提到（30 天內，或有半年內的明確催化日）但未發動者列入。發動當天移到候選，記在 `promotion`。狀態由前一份掃描推得，同一天重跑結果相同；提及過期者移出（`watchlistDropped`）。補跑較早的日期不會回頭改後面的掃描。

## 和 `vnext/launch-patterns.ts` 的關係

該模組會連帶載入 `opportunity-v3`，依 design.md 的規定把算術放在 desk 內，由 `launched/parity.test.ts` 對照。`npm run test:desk` 會先跑 `node web/scripts/sync-official-authority.mjs` 產生對照所需的官方模組，對照測試因此不會被 skip。ATR 直接用 `technical-indicator-adapter.ts` 的 `wilderAtr`。

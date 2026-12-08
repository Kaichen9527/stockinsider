# 研究台：大盤判斷（STOCK-503）

> 公開 repo：本檔只寫規則與指令，不放資料內容。

## 指令

```bash
npm run desk -- ingest --days 1             # 先補當日行情
npm run desk -- market                      # 最近收盤日；抓缺的因子後判斷
npm run desk -- market --date YYYY-MM-DD    # 指定交易日
npm run desk -- market --offline            # 只用已存資料，不連網
```

輸出：`DESK_DATA_DIR/market/regime/exposure/<日期>.json` 與 `.md`。

## 規則（門檻全部在 `core/policy.ts` 的 `market`）

| 因子 | 分數 | 缺料時 |
|---|---|---|
| 加權、櫃買趨勢 | 各 −3..+3：MA20、MA60、MA60 斜率各 ±1 | `unknown` |
| 寬度（站上 20 日均線比） | ≥55% +2；<45% −2 | `unknown`（涵蓋率 <90% 亦同） |
| 外資現貨 5 日合計 | 買超 +1、賣超 −1 | 缺口，信心 −25% |
| 融資金額（上市） | 指數跌融資增、或 20 日增 ≥8% −1；指數漲融資未增 +1 | 缺口，信心 −10% |
| 外資台指期淨未平倉 | 5 日增減達 ±5,000 口 ±1 | 同上 |
| 海外五指數 | ≥80% 站上 MA20 +1；≤20% −1 | 同上（依缺的比例） |
| 全市場本益比中位數位階 | ≥80 百分位 −1；≤20 百分位 +1 | 同上 |

- `cash`：兩指數收盤都在 MA60 下**且**寬度 <35%。只有這條規則會輸出 `cash`。
- `normal`：總分 ≥3 且加權在 MA60 上。其餘為 `reduced`。
- 分數與信心是規則值，不是機率。

## 來源

| 資料 | 來源 |
|---|---|
| 指數、日價量、融資、本益比 | STOCK-502 已存資料（見 `market-data.md`） |
| 外資買賣超金額 | TWSE `fund/BFI82U`、TPEx `insti/summary` |
| 外資台指期未平倉 | TAIFEX `futContractsDateDown`（臺股期貨 TXF） |
| 海外指數 | Yahoo chart 端點（**非官方**，免金鑰；失效時顯示缺口） |

美股取交易日**之前**一天的收盤（台北晚間當日美股尚未收盤）；日韓取當日收盤。

## 已知限制

- 寬度用未還原股價，除權息密集期會略偏低。
- 本益比位階只看已回補的約 250 個交易日。
- 沒有遲滯：寬度在 35% 附近時，`cash` 與 `reduced` 可能逐日來回。

## 給日報（STOCK-513）

用 `regime/run.ts` 的 `runMarketRegime`；版面用 `regime/render.ts` 的 `renderExposureSection`、`top10Heading`、`isReferenceOnly`（`cash` 時顯示「不建議新增部位」，Top 10 照算並標「僅供參考」）。

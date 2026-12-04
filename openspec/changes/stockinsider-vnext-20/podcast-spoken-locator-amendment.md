# Podcast spoken-source locators

T05 reuses the existing podcast sync. The index allowlist gives access to episode metadata. A separate content analysis grant for the exact feed is required before fetching a transcript. Episode summaries and chapters remain index metadata. Existing origin pinning applies to each approved transcript request.

The publisher can offer multiple transcript types for the same episode. The worker tries up to three distinct timed renditions in feed order. It accepts a nonempty WebVTT, SRT or timed JSON track with ordered starts and ends later than their starts. A malformed track fails as a unit. Valid overlapping cues and a genuine zero-second start are allowed. It evaluates the full parsed track, subject to two megabytes and 5,000 cues, and records up to 20 distinct stock codes explicitly mentioned with a marker and present in the Taiwan stock lookup. The first matching cue supplies each symbol's start/end range. Unsupported formats or an exhausted set of valid tracks leave the content unavailable.

The shared source document records the episode link and publication time, first spoken ranges and the UTF-8 transcript revision hash. It carries derived text only. The existing authorized transcript table remains the transcript analysis path. The shared document is a weak clue and still needs candidate eligibility, source review and ordinary-share validation before ranking. The sync does not attempt audio download or ASR.

References for publisher track variants and timing are [Podcast Namespace](https://podcasting2.org/docs/podcast-namespace/tags/transcript) and [WebVTT](https://www.w3.org/TR/webvtt1/). See [staging checks](evidence/2026-11-15-t05-podcast-spoken-locators.json). Creator permission, an actual usable Gooaye transcript or authorized audio, and the full source-to-site workflow remain open.

## 授權分集逐字稿

若創作者以 RSS 之外的方式提供可分析的定時逐字稿，受保護的設定 `PODCAST_AUTHORIZED_TRANSCRIPT_TRACKS` 可登錄 JSON 陣列。每筆填入 `feedUrl`、`episodeUrl`、`url`、`type`、`language` 及 `utf8Sha256`。分集的 URL 必須與同一允許清單 RSS 項目完全相符，並沿用既有內容授權與來源網域。逐字稿網址不帶憑證、查詢參數或頁內識別，雜湊以 UTF-8 稿件內容計算。保管真實網址及授權依據於既有私有設定，不提交 Git。

指定稿件失敗時，該集保持內容缺口。VTT、SRT 或時間碼 JSON 通過雜湊與時點驗證後，可保存口述定位以及證據版本。整集覆蓋、真實公司識別和獨立審查需依實際稿件分別驗收。

## 私有音訊重放（EP717）

`web/scripts/replay-podcast-private-transcript.mjs` 讀取外接碟上的本機 ASR 逐字稿與當日兩市行情名冊，直接呼叫正式的 `locatePodcastStockMentions`，只輸出無原文的收據：分集、音訊與逐字稿雜湊、段數、末段時間、名冊代號數與定位。程式不寫資料庫、不造候選。逐字稿須段落起訖遞增且結束晚於開始，否則整份拒收。

EP717 重放：2,348 段、末段 3029.58 秒、名冊 1,987 個四位數代號，明示代號定位 0。這只證明目前「標記加代號」規則沒有命中，並非整集沒有討論台股公司；口述公司名稱尚未解析。要新增名稱對照，須另案處理同名、簡稱與美股發行人，不得放寬現行代號規則。見[重放證據](evidence/2026-11-25-t05-gooaye-ep717-private-replay.json)。

## 私有音訊重放（投資癮 EP356，T11）

同一支重放腳本也接受偏移截段格式。`startSeconds`／`endSeconds` 保留整集內的絕對秒數，音訊雜湊可用 `episodeSha256`。收據接受無帳密、查詢參數及片段的標準 HTTPS 來源網址，並保留原始發布時間（RSS 的 GMT 日期轉為 ISO UTC）。分段依開始時間排序，每段結束須晚於開始，允許有效的重疊片段。

EP356 的 06:00–09:30 本機 ASR 截段共 125 段、末段 566.7 秒，對 2026-11-24 兩市名冊 1,987 個四位數代號重放，明示代號定位為 0，候選寫入 0。人工複核的兩個段落（368.26–398.82 秒、509.88–538.34 秒）是主持人的融資變化與價量分歧市場評論，未確認任何台股發行人。因此本截段只完成 Podcast 的私人取樣與時間碼核對，不產生候選；整集覆蓋、口述公司名稱解析，以及作者文章、CMoney／PressPlay 專欄與 App 的授權和驗收仍各自未完成。見[重放證據](evidence/2026-11-25-t11-wealtholic-ep356-private-replay.json)。

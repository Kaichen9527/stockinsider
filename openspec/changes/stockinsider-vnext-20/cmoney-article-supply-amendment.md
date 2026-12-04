# T15 CMoney 同學會 article-supply contract (#400)

Authority: Goal#385, T15#400, existing PR384 branch. This amendment authorizes a **fail-closed contract and offline tests only**. It enables no connector, fetch, scrape, repost, paid call, SQL apply or production change.

## What exists before this change

`bulltalk-feed.ts` accepts only licensed ranking metadata (rank, counts, link). `contentText` is empty and `candidate_discovery_eligible=false` (commit 0d16af324). Public 同學會 preview pages are not a supply: relative times, original links returning HTTP 403, and a "test feature" banner.

## Contract added (`web/src/lib/cmoney-article-supply.ts`)

A usable supply row must carry article id, author id, **absolute original time with explicit offset** (validated by `evidenceInstant`), non-empty text and feed-supplied target symbols. Missing targets remain unresolved at identification. The parser accepts a JSON array or a JSON object with a `data` array. Oversized batches and rows are rejected explicitly.

- **Duplicate author**: independence is counted per distinct author over *original* articles; two posts by one author count once.
- **Duplicate article**: the same article id reappearing (URL recurrence/refetch) is `duplicate_article` and is not counted again.
- **Repost**: supply-declared `repost_of`, a leading 【轉貼/轉錄/轉載/轉發/分享】 marker, or identical non-empty normalized content from a different author published later. Declared links take precedence and can resolve across equal clocks. Reposts inherit the upstream clock and add no author. Missing, cyclic or chronologically inconsistent upstream links are reported in `unresolvedUpstream` and project a null publication clock.
- **Identification**: the feed must name the symbol; it must be on the approved roster; content that names only a different rostered code is `content_contradicts_supply`. No name/fuzzy guessing.
- **Projection**: evidence keeps identifiers, symbols, hashes (author, content), classification and the original clock. The body and raw author field are omitted. Links require HTTPS without user information, and projection removes query parameters and fragments. The projection stays `metadata_link_only` and `candidate_discovery_eligible=false` until an independently reviewed original-content rights scope exists (same boundary as PTT).
- **Readiness**: `cmoneyArticleSupplyReadiness` requires `CMONEY_ARTICLE_SUPPLY_LICENSED=true`, a license scope ref, a real-sample SHA-256 and an https feed URL. It is not wired into `scrapeBullTalk`.

## Not done (acceptance gaps)

1. No approved CMoney article supply, license scope or real sample exists, so no real article, author id, original time or content has been acquired. Public-preview ids 188721313/188627488 (one author 961964) are used only as structural labels in tests; their bodies/times in fixtures are invented.
2. The module is not connected to the source-sync runtime or candidate admission; no original-content rights scope exists.
3. T15 stays open until a licensed supply with the fields above is provided and replayed.

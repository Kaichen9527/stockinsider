# STOCK-406 本機 staging 驗收

控制器修補基於 #416 的 `7a91d1cf9`，程式與回歸測試提交為 `b40bd2944` 及其前兩個提交。瀏覽器使用另行封裝的 Linux B `41f2415f6`。Hub 前一位 Worker 的終止原因為工具授權中止，兩個原始 worktree 均無未提交差異。[原規格與讀點限制](https://github.com/Kaichen9527/stockinsider/pull/406#issuecomment-7195573471)

## 根因與修補

原控制器只在兩個 slot 都是 launch 時準備凍結榜單。測試注入 daily A／launch B 契約後，即使 B 的 schema、cutoff 或任一投影定義不符，仍會呼叫 legacy 角色安裝。修補後控制器先驗 A 的原始快照、B 的同 cutoff 榜單與五個定義，再安裝 clone reader。每次 A/B 啟動都有對應的代理範圍。B 的 broker 回報正確 commit 後才讀五項投影。回滾後再次核對兩種讀點，收據也會向既有資產配對規則重新核對兩個 manifest。

舊版候選詳情另有 Python 相容性問題。Python 3.8、3.9 的 URL parser 沒有 `urlsplit.cache_clear()`，合法資料因此誤判缺值。改用標準庫的 `urllib.parse.clear_cache()`。歷史診斷測試採用已納入來源連結檢查的精確 Git blob，並以符合該契約的合法 fixture 驗證原定頁面解碼錯誤。

## 本機驗證

| 驗證 | 結果 |
|---|---|
| 控制器、舊版與 launch 探針、真 loopback 代理、收據、錯誤回復 | 38 項通過。混代正例注入測試契約，實際 matcher 在 SQL 和 broker 之前拒絕未登錄配對。 |
| 隔離 PostgreSQL 17.10，合成 legacy 資料 | Python 3.8.5、3.9.6、3.12.16 的三項回歸各自通過。3.12 的代理故障與清理測試也通過。 |
| `cd web && npm run build` | Node 22.23.3、Next.js 16.3.4，TypeScript 與 92/92 頁生成通過。 |
| Chromium，從首頁點選 5274 後讀取候選頁與 API | 同一凍結榜單，三組結果如表。瀏覽器 console error、page error、失敗請求與瀏覽器端 HTTP 4xx/5xx 均為 0。 |

Python 3.12 的隔離測試環境安裝了專案 staging 模組所需的 `cryptography`。定向命令如下。

```sh
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=.:scripts/tests python -m unittest \
  test_t18_mixed_readpoints test_t18_mixed_receipt test_t18_same_clone_mechanics \
  test_t18_http_subphases.HttpSubphaseTests \
  test_t18_fixed_read_proxy.FixedReadProxyTests.test_exercise_witness_uses_five_scoped_reads_and_only_projects_statuses \
  test_t18_fixed_read_proxy.FixedReadProxyTests.test_exercise_witness_rejects_wrong_binding_or_upstream_refusal \
  test_t18_fixed_read_proxy.FixedReadProxyTests.test_five_details_use_only_the_frozen_run_and_ranked_symbols \
  test_t18_fixed_read_proxy.FixedReadProxyTests.test_mixed_sequence_rebinds_loopback_for_each_release \
  test_t18_entry_boundaries.FixedT18EntryBoundariesTests.test_output_rejects_unknown_payload_counts_dates_and_namespace_id \
  test_t18_broker_diagnostics.BrokerDiagnosticTests.test_start_selects_flags_for_each_compiled_profile_and_does_not_carry_them_over \
  test_t18_broker_diagnostics.BrokerDiagnosticTests.test_start_rejects_invalid_slot_or_pair_without_stopping_any_process
```

## 固定 B 的五項投影

同一個受限代理連接合成資料與唯讀掛載的 B。五項依序為財報 EPS、季度 EPS 預估、年度／四季 EPS 預估、已審估值及論點失效條件。

| 合成案例 | 獨立代理探針 | API 與畫面 |
|---|---|---|
| 五項俱全 | 5 個 `BOUND` | 各顯示 5/5 |
| 五項均無資料 | 5 個 `NO_DATA` | 各顯示 0/5，畫面顯示缺值文案 |
| 年度／四季 EPS 的輸入雜湊錯置 | `fixed_projection_binding_rejected` | 該項隱藏，其餘 4/5 仍可見 |

同一代理共收到 65 次請求，允許 62 次，拒絕 3 次範圍外的首頁晨報 RPC，上游失敗 0。固定 B 的 verifier 在測前、測後均通過，manifest SHA-256 為 `21d8769ceaa194538d0919f767f1d4b646460c537e3d1449c42abf51c37f2364`。本機重播指令為瀏覽器證據目錄內的 `sh replay.sh`。測後已清理暫存服務、容器及專屬網路。

正式 A `dd59817f` 的封裝與獨立核准的 A/B 配對仍待提供。真備份、真凍結榜單、同一 Contabo 隔離副本的 A→B→A 和獨立審查／CI 是後續正式驗收條件。

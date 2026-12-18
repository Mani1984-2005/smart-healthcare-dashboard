# MediCare Pro — Phase 1.3E Stage 9.5: `countQuery` Audit Report

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch / Baseline HEAD:** `feat/medicare-voice-intelligence-integration` (`08c54794c84c8ba9194d38fd78e0c164dfc423fe`)  

---

## 1. Root Cause of Stage 9.4 HTTP Bottleneck

In `backend/src/controllers/search.controller.js`, `advancedSearch` executes `Promise.all([pool.query(listQuery, listParams), pool.query(countQuery, values)])`. While Stage 9.2 accelerated `listQuery` using Strategy D (`Top-N Per-Branch UNION`), `countQuery` remained the original `OR + EXISTS` query.

## 2. `EXPLAIN (ANALYZE, BUFFERS)` Comparison (`100,000` Rows, `FIVE_GIN`)

| Workload | Legacy `OR + EXISTS` `countQuery` | `UNION` `countQuery` | Delta |
|---|---|---|---|
| **Selective** (`%RarePatient95%`) | `Planning: 6.301 ms`, **`Execution: 84.650 ms`**, `Buffers: hit=578 read=4` | `Planning: 1.281 ms`, **`Execution: 0.807 ms`**, `Buffers: hit=90` | **-99.0% (`105x` faster)** |
| **Common** (`%Metformin%`, `10,000` matches) | `Planning: 0.383 ms`, **`Execution: 83.799 ms`**, `Buffers: hit=21` | `Planning: 0.923 ms`, **`Execution: 49.655 ms`**, `Buffers: hit=84` | **-40.7%** |

## 3. Design Selection

- **Selected:** 4-branch `UNION` CTE (`SELECT COUNT(*)::int AS total FROM matched`), because `UNION` performs exact set deduplication of `ai_analyses.id` across overlapping branches (whereas summing individual branch counts would double-count overlapping matches).

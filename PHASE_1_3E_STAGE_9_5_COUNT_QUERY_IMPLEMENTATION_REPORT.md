# MediCare Pro — Phase 1.3E Stage 9.5: `countQuery` Implementation Report

**Repository:** `E:\MediCare-Pro\smart-healthcare-dashboard`  
**Branch / HEAD:** `feat/medicare-voice-intelligence-integration` (`08c54794c84c8ba9194d38fd78e0c164dfc423fe`, no commits created)  

---

## 1. Files Modified

1. `backend/src/controllers/search.controller.js`:
   - Added `UNION`-based `countQuery` when free-text `q` is present, sharing `baseWherePrefix` (tenant `p.hospital_id`, patient `p.patient_id::text`, and all active filter predicates) across all 4 `UNION` branches (`patient_name`, `doctor_name`, `diagnosis`, `extracted_medicines.generic_name`).
   - Added independent rollback feature flags `SEARCH_COUNT_STRATEGY=legacy` and `SEARCH_USE_UNION_COUNT=false`, preserving the original `OR + EXISTS` `countQuery` in full.
2. `backend/tests/searchTenantIsolation.test.js`:
   - Updated the Strategy D vs. Strategy A equivalence test to compare default (`Strategy D + UNION count`) against full legacy rollback (`SEARCH_STRATEGY=legacy` + `SEARCH_COUNT_STRATEGY=legacy`).

## 2. Rollback Procedure

- **Rollback `countQuery` only:** Set `SEARCH_COUNT_STRATEGY=legacy` (or `SEARCH_USE_UNION_COUNT=false`) and restart Express.
- **Rollback both `listQuery` and `countQuery`:** Set `SEARCH_STRATEGY=legacy` and `SEARCH_COUNT_STRATEGY=legacy` and restart Express.

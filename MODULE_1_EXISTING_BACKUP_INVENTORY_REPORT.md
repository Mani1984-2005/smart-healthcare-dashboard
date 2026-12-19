# MediCare Pro — Complete Existing Backup Inventory & Storage Optimization Report

**Date:** 2026-12-19  
**Mode:** Strictly read-only inspection (zero files moved, deleted, renamed, overwritten, or created under backup dirs; zero writes to `C:`; zero production DB access; zero commits/pushes).  
**Drive `E:` Capacity:** `82.52 GiB` total | **`57.25 GiB` free** (`61,471,801,344` bytes).  
**Physical Disk Note:** Both `C:` and `E:` reside on physical **Disk `0`** (`SKHynix_HFS512GEJ4X112N`). No external/off-disk DR exists yet.

---

## 1. Top-Level Backup & Recovery Folder Summary (`E:\`)

| Folder | Files | Total Size | Purpose |
|---|---:|---:|---|
| `E:\backups\` | `5` | `391,020` B (`0.37 MB`) | Primary PostgreSQL backups (1 encrypted AES-256-GCM + sidecar, 2 unencrypted dumps, 1 backup log) |
| `E:\MediCare-Backups\` | `10` | `3,503,633` B (`3.34 MB`) | Legacy Dec 14 PG backup + versioned `Module-1\gen-20261219T105915Z\` (`7` artifacts + `manifest.json` + `manifest.sha256`) |
| `E:\MediCare-Pro-Backups\` | `1` | `57,708` B (`0.06 MB`) | Oldest Nov 27 PG backup (`medicare_pro_20261127_002427.backup`) |
| `E:\MediCarePro_Backups\` | `1,372` | `26,786,166` B (`25.55 MB`) | Pre-sync source snapshot (`MediCare-Pro_PreSync_20261203`, dated `2026-11-27`) |
| `E:\MediCare-Recovery-2026-12-15\` | `2,340` | `145,184,459` B (`138.46 MB`) | Full Dec 15 recovery snapshot (`Nested-MediCare`, `Outer-MediCare`, `Voice-Intelligence`) |
| `E:\MediCare-Secrets\` | `3` | `293` B | Protected secret files (**metadata only inspected** — zero contents read) |
| **Total Backup/Recovery Footprint** | **`3,731`** | **`~167.78 MB`** | **`< 0.3%` of `E:` free space** |

*Note: `E:\MediCare-Pro\` and `E:\MediCare-Voice-Intelligence\` are active working repositories (not counted as backups). No `E:\MediCare-Recovery\` directory exists; the actual path is `E:\MediCare-Recovery-2026-12-15\`.*

---

## 2. Verified PostgreSQL, Encrypted & Archive Artifacts

| Path | Type | Size (B) | Modified (UTC) | SHA-256 | Verification |
|---|---|---:|---|---|---|
| `E:\backups\medicare-pro-medicare_pro-20261217T182006Z.dump.enc` | Encrypted PG dump | `162,396` | `2026-12-17T18:20:07Z` | `C4579FD51E7CBC6C1C40BF5C81A08E56282F96C7BC2A11A907373FE5291CA0CC` | **PASS** (`.sha256` sidecar match) |
| `E:\backups\medicare_pro_pre_cutover_20261216_160025.dump` | Unencrypted PG dump | `158,340` | `2026-12-16T10:30:26Z` | `0CD585C8BF615516162B9CDD99AED1A186053105A208AE74475BE83A1F257493` | **PASS** (`pg_restore --list`: `350` TOC lines) |
| `E:\backups\medicare_pro_pre_reconcile.dump` | Unencrypted PG dump | `69,858` | `2026-12-15T20:24:27Z` | `401510B32EFC9415EDEB65994C83CA460376775D5E95B495339FDBD736792EE7` | **PASS** (`pg_restore --list`: `155` TOC lines) |
| `E:\MediCare-Backups\medicare_pro_20261214_120554.backup` | Unencrypted PG backup | `69,693` | `2026-12-14T06:35:59Z` | `8A4E45DD4FFCDCE35C8E1B67C7CBE2D0A11DE435B6B2AEE3A7DF2B15180771FF` | **PASS** (`pg_restore --list`: `155` TOC lines) |
| `E:\MediCare-Pro-Backups\medicare_pro_20261127_002427.backup` | Unencrypted PG backup | `57,708` | `2026-11-26T18:54:27Z` | `7ADEABE73A0219D6943E604EE4523FB98B65FC5B570FBD8244C73729E4C2DF17` | **PASS** (`pg_restore --list`: `138` TOC lines) |
| `E:\MediCare-Pro\smart-healthcare-dashboard\navigation-sync-20261010.bundle` | Git bundle (complete) | `2,815,685` | `2026-11-27T18:49:19Z` | `DCD30D2B7B0CE4812A3DA734D911300F091A23B0E700CA2B7F302C1D81D3914C` | **PASS** (`git bundle verify`: `is okay`) |
| `E:\MediCare-Pro\smart-healthcare-dashboard\0001-feat-sync-AI-Studio-navigation-improvements.patch` | Git format-patch | `153,524` | `2026-11-27T18:49:19Z` | `1F1BB5BFC80482ABF9AC3B5BA022F2E45104E45B63DEB23405491FEBFF021B26` | **PASS** (hash verified) |
| `E:\MediCare-Backups\Module-1\gen-20261219T105915Z\manifest.json` | Manifest (`7` files) | `4,244` | `2026-12-19T10:59:15Z` | `DB9880CFEFC3A0F12A5005010B60773A012563F00964447E355651E500B7A05F` | **PASS** (`manifest.sha256` + `7/7` restored match) |

### Secrets Metadata Only (`E:\MediCare-Secrets\`, Contents Never Read)
- `.backup_encryption.key` (`47` B, `2026-12-17T18:18:25Z`)
- `.medicare_backup.env` (`124` B, `2026-12-17T18:18:25Z`)
- `.medicare_migrator.env` (`122` B, `2026-12-16T11:19:53Z`)

---

## 3. Duplicate Analysis & Coverage Assessment
- **Intentional verified copies (not wasted space):** `E:\MediCare-Backups\Module-1\gen-20261219T105915Z\` duplicates the `7` core artifacts (`3.27 MiB` total) in a single versioned, manifest-verified generation.
- **Unique older backups NOT yet in `gen-20261219T105915Z\`:**
  - `E:\MediCare-Pro-Backups\medicare_pro_20261127_002427.backup` (`57,708` B, Nov 27 baseline, `138` TOC lines — verified healthy).
- **Source snapshots (`164.01 MB` combined):** `E:\MediCarePro_Backups\` (`25.55 MB`) and `E:\MediCare-Recovery-2026-12-15\` (`138.46 MB`) are distinct historical snapshots — **retain untouched** (total footprint is `< 0.3%` of `57.25 GiB` free space on `E:`).
- **Corrupted or unverifiable backups:** **Zero** found across all verified database dumps, encrypted sidecar, Git bundle, and manifest.

---

## 4. Missing Artifacts & Recommended Organization (No Action Executed)
1. **Include Nov 27 backup** (`medicare_pro_20261127_002427.backup`) in the next versioned `E:\MediCare-Backups\Module-1\` generation when authorized.
2. **Off-disk / off-site DR gap:** Still the **only** true recovery weakness (`C10` remains `BLOCKED` until an external disk, USB drive, or authorized encrypted cloud/network backup is available).
3. **Recommended E: structure (keep all existing dirs untouched):** Continue storing new immutable generations under `E:\MediCare-Backups\Module-1\gen-<UTC>\` with `manifest.json` + `manifest.sha256`, and keep secrets isolated in `E:\MediCare-Secrets\`.
4. **No cleanup recommended:** Total backup usage (`~168 MB`) is negligible compared to `57.25 GiB` free on `E:`.

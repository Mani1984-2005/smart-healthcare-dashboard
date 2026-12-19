# MediCare Pro — Module 1 C10 External Storage Discovery

**Date:** 2026-12-19  
**Mode:** Strictly read-only hardware/storage inspection (no formatting, partitioning, copying, or deleting).

## 1. Summary Answers
1. **Total physical disks:** **`1`**
2. **External USB HDD/SSD detected?** **No.** Only USB Root Hub / Host Controller and two internal USB composite devices (`VID_048D&PID_C993`, `VID_04F2&PID_B7B9`) are present — zero USB mass-storage/disk devices.
3. **Model & capacity:** `SKHynix_HFS512GEJ4X112N` (NVMe SSD, `\\.\PHYSICALDRIVE0`, `512,105,932,800` bytes / `~476.94 GiB`, Healthy / OK, Serial `0000_0000_0000_0000_ACE4_2E00_410B_0783.`).
4. **Disk number & associated volumes:**
   - Disk `0`, Partition `1`: `272,629,760` B (EFI/system, no drive letter)
   - Disk `0`, Partition `2`: `16,777,216` B (MSR, no drive letter)
   - Disk `0`, Partition `3`: **`C:`** (`Windows-SSD`, NTFS, Fixed `DriveType=3`, `420,778,156,032` B total, `92,634,537,984` B free)
   - Disk `0`, Partition `4`: **`E:`** (`New Volume`, NTFS, Fixed `DriveType=3`, `88,609,996,800` B total, `56,133,771,264` B free)
   - Disk `0`, Partition `5`: `2,097,152,000` B (recovery, no drive letter)
5. **Independent of Disk `0`?** **No** — Disk `0` is the **only** physical disk.
6. **Suitable for C10 independent backup requirement?** **No** (`C10` remains **`BLOCKED`** until an external physical disk or approved network/cloud backup destination is connected).

## 2. Raw Discovery Evidence

### `Win32_DiskDrive`
- `Model`: `SKHynix_HFS512GEJ4X112N`
- `DeviceID`: `\\.\PHYSICALDRIVE0`
- `InterfaceType`: `SCSI` (NVMe)
- `MediaType`: `Fixed hard disk media`
- `Size`: `512105932800`
- `SerialNumber`: `0000_0000_0000_0000_ACE4_2E00_410B_0783.`
- `PNPDeviceID`: `SCSI\DISK&VEN_NVME&PROD_SKHYNIX_HFS512GE\5&FA9430C&0&000000`

### `Get-PhysicalDisk`
- `SKHynix_HFS512GEJ4X112N` | `SSD` | `NVMe` | `Healthy` | `OK` | `512110190592`

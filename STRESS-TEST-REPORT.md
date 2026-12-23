# Feature, Security and Responsive Regression Report

**Run date:** 2026-12-21 (Asia/Kolkata)
**Data policy:** Synthetic data only. No live API, farm database, passwords, or private information was used.

## Results

- Frontend online-only security suite: **PASS**; backend auth, snapshot, direct writes, fail-closed offline behavior, and two-confirmation Superadmin clear were exercised. No browser record persistence or upload replay.
- Backend API integration suite: **7/7 PASS**. Coverage includes work-area/PH authorization, store stock balance, mandatory and unique receipt bills (multi-line receipt batches and forged group rejection), Agronomy out-of-stock report, Rose packing attendance access, PH-to-Agronomy completion matching, automatic first-Admin promotion, server-enforced 24-hour edit/delete restrictions, Superadmin override, and active-farm clear scope.
- Browser Chromium smoke test: **PASS** at 320, 360, 375, 390, 430, 768, 1024, and 1366 CSS px plus 812×375 landscape, with relevant feature checks. No page-level horizontal overflow or JavaScript page errors.
- UI feature checks: PH equal-split option absent; PH filter and recent movement controls present; Excel template downloads and parses back through the import flow; bill field is required; Packhouse attendance links to the Rose report; Agronomy out-of-stock report loads.
- Inline JavaScript syntax, backend syntax, and `git diff --check`: **PASS**.

## Limits

This is automated synthetic-data validation, not a manual review on physical iOS/Android devices or the Windows installer. No stable HTTPS API address was configured and there was no deployment or real-farm data access. Superadmin migration and all mutation protections were tested in isolated temporary SQLite databases.

# Supabase migration validation report

Date: 2026-12-21

## Passed

- Frontend online-only security regression (`npm test`): **PASS**. Checks fail-closed sign-in, legacy-local-data handling, server snapshot before app access, direct writes/no offline queue, superadmin clear confirmations, and disconnect behavior. Synthetic records and mocked API only.
- Chromium responsive/high-volume stress (`python tests/browser_stress_smoke.py`): **PASS**. Eight viewport widths (320, 360, 375, 390, 430, 768, 1024, 1366 px) plus landscape; no horizontal overflow or browser errors.
- High-volume render pass with synthetic data: 1,200 daily records, 600 packing records, 600 department records, 1,200 store movements, and 500 Agronomy instructions. Rendered 1,200 PH rows, 600 packing rows, 600 department rows, 500 Store ledger rows (the UI intentionally caps that list at 500), and 500 Agronomy cards.
- Feature smoke: PH filter/import/template and workbook import, required Store receipt bill, two-line Store receipt, recent Store edit controls, Rose-report-linked attendance, and Agronomy out-of-stock report: **PASS**.
- Deno type checks for `vff-api` and `bootstrap-admin`: **PASS**.
- PostgreSQL syntax parser: both standalone SQL and migration parse as 34 statements: **PASS**. This is parser validation only, not execution in Supabase/PostgreSQL.
- Legacy Express reference backend suite: **8/8 PASS**. This is useful behavior-reference coverage; it does not execute the Supabase Edge API.

## Not verified here

- No Supabase project credentials are available in this workspace, so the SQL was not run against a Supabase database; Edge Functions were not deployed; database-backed login, session rotation, permissions, and data mutations were not live end-to-end tested.
- The high-volume test is a browser/UI stress test using synthetic data and mocked Edge API responses. It is not a Postgres load test or a concurrency/race test against a live project.
- MSN Weather is not integrated: official MSN partner API access requires assigned credentials, and the legacy public endpoint is retired. Weather remains explicitly unavailable until an authorized provider is configured.

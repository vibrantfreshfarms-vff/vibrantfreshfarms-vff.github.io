# Frontend Offline Stress Test Report

**Run date:** 2026-12-19 (Asia/Kolkata)  
**Test target:** GitHub frontend only; no API server/database was started or attached.  
**Data policy:** All created test content was synthetic and isolated in a fresh jsdom origin. No farm records or credentials were imported.

## Result

**PASS** — automated frontend offline and reconnect simulation completed with no jsdom runtime errors.

- Seven primary navigation tabs activated: Home, Reports, PH, Packhouse, Departments, Store, Agronomy.
- 273 interactive controls were present across the exercised screens; 190 `input`/`change` events were dispatched to enabled, non-file form fields.
- 116 rendered, enabled buttons were dispatched in an isolated synthetic DOM. Destructive reset/logout and save/delete actions requiring explicit values were excluded from the blind sweep; relevant create/update flows were tested explicitly below.
- Local create workflows passed for PH daily records, Packhouse report, Department attendance, Store receipt/stock balance, and Agronomy instructions/status.
- Local state survived a simulated page reload using only browser storage.
- A second offline PH entry was accepted after setting `navigator.onLine` to false.
- Pending queues were replayed after an `online` event against a deterministic in-memory mock API. The test verified automatic POST attempts for daily, packing, department, store, and Agronomy data and verified queued writes cleared after successful mock responses. This was a mock reconnect test, not a connection to a real backend.
- Duplicate control IDs: 0. Captured jsdom errors: 0. Real backend requests: 0.

## Additional checks

- JavaScript syntax checks passed for both frontend copies, `sw.js`, and the Cloudflare worker.
- The primary `index.html` and `cloudflare/public/index.html` copies are byte-identical.
- Python compilation passed for the API and its integration/load test.
- The isolated backend suite passed separately: 10,600 synthetic rows in 0.62 seconds (~16,988 rows/second); 50-client populated reads in 1.17 seconds; read burst in 0.08 seconds; 500-write burst in 0.04 seconds. The test suite used a temporary database and is supplemental—it is not evidence of frontend browser coverage.

## Limits

This is automated DOM/event coverage under jsdom, not a manual visual review on a real desktop or phone browser. jsdom does not fully implement layout, touch, PWA installation, browser service-worker lifecycle, real quota behavior, or actual network/TLS/CORS behavior. Reconnect was verified with a deterministic mock API and must still be validated against the user's separately configured backend. The blind control sweep deliberately avoids destructive/credential-sensitive actions; representative data create, status, local persistence, and queued replay flows are covered explicitly.

# Vibrant Fresh Tracker — GitHub Frontend Package

This folder is the static, frontend-only version of Vibrant Fresh Tracker. It contains no API server, database, database migrations, secrets, farm records, Docker files, or backend deployment configuration. The app opens in local-first mode with the backend URL left blank.

## Upload to GitHub Pages

1. Extract/copy the contents of this folder into the **root** of a GitHub repository. Keep the `.github/workflows/deploy-pages.yml` file and the `assets/` directory.
2. On GitHub, open **Settings → Pages** and set the source to **GitHub Actions**.
3. Push the files to the repository's `main` branch. The included workflow publishes the frontend without any API URL or backend GitHub variable.
4. Open the Pages URL once while online. The service worker caches the app shell so it can be reopened offline afterward. On mobile, use the browser's **Add to Home Screen / Install** action after that first visit.

For a normal project repository the Pages URL includes the repository name (`https://OWNER.github.io/REPOSITORY/`). The app and worker use relative paths, so they support both project Pages and a user/organization Pages root.

## Local and offline use

- Choose **Continue on this device · works offline** on the sign-in screen to enter local mode. Local records and configuration persist in that browser profile on that device.
- Daily PH, packhouse, department, store, and Agronomy entries are saved locally. Pending sync edits remain in browser storage and are not labelled as synced.
- Use **Export JSON backup** regularly. Clearing browser site data, using a different browser/profile/device, or uninstalling without browser-data retention can remove locally stored records. Local browser storage is not an encrypted backup or shared database.
- A first visit to a hosted site requires a connection to download the site. Offline reopening works after the app shell has been cached. Static hosting cannot make devices share data while no backend is connected.
- Local mode is for one device and does not create server users. User/account creation and cross-device sharing require the backend and valid backend credentials.

## Connect a backend later (optional)

The endpoint setting is public configuration, not a credential. When the backend is ready, edit `api-config.js` and set the HTTPS origin, for example:

```js
window.VFF_API_BASE = "https://your-api.example.com";
```

Commit and redeploy. Then sign in using a user created by that backend. Once a valid backend session exists, queued edits replay automatically when the browser is online and the backend responds; reconnect is handled automatically. If you have been using local-only mode, you must sign in to the backend once so the app has authorization to sync. The backend must implement the app's `/api/auth/login`, `/api/snapshot`, record/packing/department/store sync routes, `/api/config`, `/api/agronomy-instructions`, and related endpoints. Agronomy create must accept stable client-provided IDs for idempotent retry.

Do not put passwords, tokens, signing keys, database files, farm exports, or private API credentials into this frontend repository. Do not configure the Pages workflow with backend secrets; `VFF_API_BASE` is intentionally not required to publish the static app.

## Frontend-only test

The offline DOM stress test uses isolated synthetic records and a deterministic mock API; it does not start or attach a real backend. To run it with Node.js 18 or newer:

```sh
npm ci
npm test
```

See `STRESS-TEST-REPORT.md` for the exact coverage and limitations. The app itself has no Node runtime/dependency; Node is only for running the test.

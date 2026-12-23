# Vibrant Fresh Tracker

Online-only farm operations frontend for GitHub Pages, plus a Windows-hosted API/SQLite backend and guided installer.

## System at a glance

```text
Staff browser (10–12 app users)
  ├─ stable website: https://vibrantfreshfarms-vff.github.io/
  └─ HTTPS API: stable Tailscale Funnel *.ts.net address
                  ↓
        Windows PC: Node API + local SQLite
```

The frontend stays public on GitHub Pages. The API and farm data stay on the Windows PC. Tailscale Funnel publishes the local API; it does not make the PC available while powered off. Backend authentication and a live server connection are required to open the farm app. Record changes are sent directly to the API; no offline records or upload queues are stored in the browser. If the API becomes unreachable, access closes until the server can verify the user again.

See [`docs/system-diagram.svg`](docs/system-diagram.svg) and [`docs/SETUP-GUIDE.md`](docs/SETUP-GUIDE.md).

## Before using Tailscale for the farm

Tailscale's current documentation says Funnel is available on all plans, is in beta, and has a non-configurable bandwidth limit. The free Personal plan is described as non-commercial; Standard is listed at US$8 per Tailscale user/month. This is a farm/business use case, so check Tailscale's current plan terms before enabling Funnel for live records. The 10–12 staff are app users and are not added to the Tailscale tailnet by this setup.

- [Tailscale Funnel documentation](https://tailscale.com/kb/1223/funnel)
- [Tailscale plans](https://tailscale.com/pricing)

## GitHub Pages deployment

1. Upload the repository contents to the GitHub repository root. Keep `.github/workflows/deploy-pages.yml`, `assets/`, `api-config.js`, `index.html`, `manifest.webmanifest`, and `sw.js`.
2. Choose **Settings → Pages → Build and deployment → GitHub Actions**.
3. Push to `main` or run the workflow manually. The workflow runs the frontend tests and publishes the static frontend only.
4. Frontend build/link: `https://vibrantfreshfarms-vff.github.io/`.

`api-config.js` is the upload-time configuration file for the public API origin. Once the server has a stable HTTPS address, set `window.VFF_API_BASE` in that file before uploading it with the app; it contains an address, not a secret. The login page keeps a small, collapsed **Server address** button for exceptional manual setup. A `?api=` link can still override the embedded value when needed.

On iPhone/iPad, open the deployed HTTPS site in Safari, tap **Share → Add to Home Screen**, and launch it from the new icon (enable **Open as Web App** if iOS shows that option). The manifest and Apple touch icon are configured for standalone launch; the layout respects the iPhone safe areas and changing viewport height. Sign-in and records still require a live backend connection.

## Windows install

The Windows setup can be started from the repository using [`windows-installer/Install.cmd`](windows-installer/Install.cmd), or downloaded as an unsigned setup executable. In **Actions → Build Windows Setup Installer**, run the workflow on `main`, then download the `VibrantFreshTrackerSetup-Windows` artifact and save `VibrantFreshTrackerSetup.exe` before the artifact expires. Windows may show an Unknown publisher warning because the executable is not code-signed.

The guided installer installs Node.js LTS if needed, installs the backend packages, initializes the local database and first admin, optionally installs Tailscale, adds API autostart at user sign-in, and creates desktop start/stop shortcuts. It does not subscribe to a Tailscale plan, configure an account, or put credentials in GitHub.

Follow [`docs/SETUP-GUIDE.md`](docs/SETUP-GUIDE.md) to finish Tailscale login/approval, get the stable API hostname, share the staff link, and operate/backup the system.

## Operational rules added

- PH production/attendance supports individual assigned-PH entry and a downloadable `.xlsx` import template; `.xlsx` and CSV files can be imported while connected to the live API. The equal-split PH entry has been removed.
- Recent PH, department, packing, Agronomy, and Store movements expose edit/delete controls only while the record is within 24 hours; the API enforces the same rule. A Superadmin has a global override. On upgrade, the earliest existing Admin is promoted automatically when no Superadmin exists.
- Store receipts require a bill number. Bills are unique per farm; multiple item lines from one receipt may share a bill as a single receipt batch.
- PH activity completion is cross-checked against matching pending Agronomy work and marks matches done. Agronomy pesticide names are added to the Store catalogue, and Agronomy includes a live out-of-stock report. Department Packhouse Men/Women values come from the Rose packing report and are read-only in attendance.

## Backend

- Location: `backend/`
- API listens on `127.0.0.1:3000`; do not bind it to all interfaces or port-forward it.
- SQLite database: `backend/data/vff-tracker.sqlite` (Windows install location: `C:\ProgramData\VFFTracker\backend\data\vff-tracker.sqlite`).
- First-run setup is one-time and creates a farm and initial Admin (also the first Superadmin); no default password is shipped. During upgrades, the earliest existing Admin is promoted if no Superadmin is present.
- Passwords are hashed; API sessions use a local JWT signing secret; login is rate limited; CORS allows the Pages origin.
- Required app routes for auth, snapshot/sync, config, farms/users, stock and Agronomy are implemented. Weather is optional and intentionally not configured without a licensed provider key.

For local backend development, use Node.js 22.14 or newer (through Node 24), then run:

```sh
cd backend
npm ci
npm test
npm start
```

Set `JWT_SECRET` to a random 32+ character value before running the backend outside the guided installer. Never commit `backend/.env`, the SQLite database, exports, tokens, or passwords.

## Tests

Frontend online-only security regression tests:

```sh
npm ci
npm test
```

Backend API smoke/security-contract tests:

```sh
cd backend
npm ci
npm test
```

The frontend test uses synthetic records and mock requests. The backend tests use an isolated temporary SQLite database. Neither test touches real farm data.

## Important limitations

- The responsive interface reflows for narrow phones, tablets, landscape screens, and desktop widths; tables and longer forms use contained scrolling rather than widening the page.
- The Windows PC is a single point of failure. It must be on and online during shared operations; GitHub Pages remaining online does not keep the API alive.
- Online-only security mode: login must be verified by the backend database, and edits require the live API. No new local record persistence or queued/replayed uploads are supported.
- Only the Superadmin can clear operational records for the currently selected farm from **Settings → Data & backup**. The action requires two separate warning confirmations, is enforced server-side, and preserves farm settings, users, and all other farms. Export a backup first; this deletion cannot be undone.
- Data left in browser storage by older offline-first versions is not loaded or synchronized. The app shows a warning and offers export plus explicit user-directed deletion; it does not silently erase the old data.
- Weather is disabled until an appropriate server-side provider/key is configured. No weather secret is placed in the public frontend.
- This is a self-hosted starter package, not an independent penetration-tested production system. Use separate accounts, off-device backups, Windows updates, and verify permissions with test users before live rollout.

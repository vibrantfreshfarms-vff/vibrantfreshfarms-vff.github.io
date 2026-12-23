# Vibrant Fresh Tracker — guided setup

This package adds a Windows-hosted API and SQLite database to the existing GitHub Pages frontend. The guided setup can be run from the PowerShell/cmd files or downloaded as an unsigned `.exe` built by the **Build Windows Setup Installer** GitHub Actions workflow. Download the `VibrantFreshTrackerSetup-Windows` artifact and save it locally; Windows may show an Unknown publisher warning because the executable is not code-signed. The setup downloads official Node.js LTS and Tailscale Windows installers when needed, installs backend packages, creates the database and first admin, and adds desktop start/stop controls.

## Read this first: Tailscale plan and access model

The 10–12 staff accounts are **application users**, not Tailscale accounts. Tailscale Funnel makes the API public at a stable `*.ts.net` hostname, so staff use their normal browser and the app's own username/password. The installer does not invite staff to your tailnet.

Tailscale's current documentation says Funnel is available on all plans, but it is beta and has a non-configurable bandwidth limit. The Personal plan is described as non-commercial use; Tailscale lists Standard at US$8 per Tailscale user/month. Because this is a farm/business use case, do not assume that the Personal free plan is permitted. Check the current plan terms with Tailscale before enabling it for live farm records. Plan details can change:

- [Funnel docs](https://tailscale.com/kb/1223/funnel)
- [Tailscale plans](https://tailscale.com/pricing)

The application users are not added to Tailscale. Only the Windows host/operator needs to use the tailnet to run Funnel. Funnel exposes the API to the public internet, so the API still enforces farm login, user roles, and rate limits. Do not treat the hostname as a password.

## Prerequisites

- Windows 10 or 11 PC, administrator permission to install software, and internet access while setting up.
- Keep the PC and its internet connection on during the hours shared login/sync are needed. When the PC is off, GitHub Pages stays online but shared API operations are unavailable.
- A Tailscale account/tailnet on a plan permitted for your farm use. The install guide will not create an account, accept terms, or store a Tailscale auth key.
- A GitHub Pages site at `https://vibrantfreshfarms-vff.github.io/` and permission to upload/commit this package to the repository.
- A location for a second copy of backups, such as an external USB drive or a protected office file share.

No public-IP address, router forwarding, purchased domain, PostgreSQL, or AccuWeather API key is needed for the Funnel design.

## Install on Windows

1. Download/extract the complete project ZIP (or clone the GitHub repository) onto the Windows PC.
2. Open `windows-installer` and double-click **Install.cmd**. Approve the Windows administrator prompt.
3. Follow the prompts. The installer will install Node.js LTS if needed, install Tailscale if needed, install the API packages, create a local-only signing secret, initialize the farm database, and prompt you to create the first admin password. Use at least 14 characters. The password is entered as a hidden secure prompt; do not put it in GitHub or send it to anyone.
4. The installer can add API autostart at this Windows account's sign-in. It also creates desktop **Start VFF Tracker** and **Stop VFF Tracker** controls.
5. Sign in to Tailscale on this PC and confirm the account/plan is valid for business use. Enable MagicDNS/HTTPS in the Tailscale admin console if asked.
6. Double-click **Start VFF Tracker**. Confirm that your selected Tailscale plan permits business use (the script asks for `YES` before enabling Funnel). The first time, Tailscale may also ask you to approve Funnel. Approve it in the browser/admin console. The start window prints the stable API hostname and a ready-to-share GitHub Pages link. It also writes that link to `C:\ProgramData\VFFTracker\staff-app-link.txt`.
7. Open the staff link on a phone using mobile data. Confirm the app loads, sign in with the first admin, and create individual staff accounts in the app's user-management settings. Never share the initial admin login among staff.

The public site link has the form:

```text
https://vibrantfreshfarms-vff.github.io/?api=https%3A%2F%2F<your-node>.<your-tailnet>.ts.net
```

The installer builds this link after it sees the Funnel hostname. The frontend saves the public API address in each user's browser and removes the `?api=` parameter from the displayed URL. Alternatively, a user can open **Connect to the shared farm server** on the login page and paste the HTTPS API origin once. This is public configuration only; it is not a secret.

## Upload the final frontend build to GitHub

1. In the GitHub repository, upload/commit the root contents of this package, including `.github/workflows/deploy-pages.yml`, `api-config.js`, `index.html`, `sw.js`, `assets/`, `backend/`, `windows-installer/`, and `docs/`.
2. In GitHub, choose **Settings → Pages → Build and deployment → GitHub Actions**.
3. Push the files to the `main` branch or manually run the workflow. The workflow publishes only the static frontend. Backend code, database, installer, passwords, and signing keys are not uploaded by the Pages artifact.
4. Open `https://vibrantfreshfarms-vff.github.io/` once online so the new service worker/app shell is cached on user devices.

`api-config.js` is the upload-time configuration file for the public API origin. After the server has a stable HTTPS address, set `window.VFF_API_BASE` in that file, then upload it together with `index.html` and the other frontend assets. This is a public origin, not a secret; do not put credentials there. The login page has a small, collapsed **Server address** button for manual setup when needed, and a `?api=` link may override the embedded origin.

For iPhone/iPad, open the deployed HTTPS site in Safari and choose **Share → Add to Home Screen**; launch the installed icon (and choose **Open as Web App** if prompted). The manifest and Apple touch icon enable standalone mode, while the UI accounts for iOS safe-area insets and dynamic viewport sizing. Farm login and data entry remain online-only and require the API.

## Daily operation

- Start: double-click **Start VFF Tracker**. It starts the local API and enables the Funnel. Staff can use the same GitHub Pages link each day because the `.ts.net` hostname is stable for the same Tailscale node/tailnet.
- Stop: double-click **Stop VFF Tracker**. It disables the public Funnel and stops the API. This leaves the public static website online but makes shared data/login unavailable until the PC is started again.
- If the PC signs out/reboots, sign in to the same Windows/Tailscale account. Funnel background mode and the API autostart task are configured to resume; if not, use the Start desktop shortcut.
- This build is online-only. Confirm entries have completed against the server before stopping it. If the server is offline, users cannot enter the app and new edits are neither stored locally nor queued for later replay. Legacy offline data from older builds is disclosed on the login page and can be exported before the user explicitly clears it.

## Backups and secrets

Admins can export the current server snapshot under **Settings → Data & backup**. The same panel has a Superadmin-only **Clear all operational data for this farm** action with two confirmation dialogs. It permanently removes daily, packhouse, department, store, and agronomy records for the active farm only; it retains users, farm settings, and other farms. Make and verify a separate backup before using this irreversible action.

- Database: `C:\ProgramData\VFFTracker\backend\data\vff-tracker.sqlite` (SQLite WAL files may also exist while running). Use the packaged backup tool or stop the API before copying the database. Keep dated backups outside this PC and test restoring one.
- Logs: `C:\ProgramData\VFFTracker\logs\`.
- Local secret: `C:\ProgramData\VFFTracker\backend\.env` contains the JWT signing secret and must not be committed or shared. The installer restricts its Windows ACL.
- Never expose TCP 3000, SQLite files, Windows Remote Desktop, or file sharing. The API binds only to `127.0.0.1:3000`; Funnel is configured to forward just that local API service.
- Use Windows updates, a strong Windows account password, and BitLocker/device encryption if available. A PC can fail; use off-device backups.

## Weather and known scope

Core farm records, sync, login, user roles, config, stock movements, and Agronomy sync are wired to the included API. Weather is an optional provider and is intentionally not configured by this package because no licensed AccuWeather key was supplied. The weather widget displays an unavailable/not-configured message; it does not block farm logging or syncing. No secret or weather key is placed in the frontend.

## Smoke-test checklist

- `http://127.0.0.1:3000/healthz` returns `{"ok":true,...}` on the Windows host.
- `tailscale funnel status` shows the same HTTPS `*.ts.net` API hostname after a stop/start.
- From a device on mobile data, open the generated staff link, sign in, add a harmless test entry, and verify it appears after refresh on a second device.
- Stop the server; verify the GitHub Pages shell shows the sign-in screen and cannot open farm records. Restart; verify server-side sign-in succeeds. Confirm no writes were queued during the outage.
- Verify non-admin users only see assigned work areas/polyhouses. Create separate accounts and remove test records before real use.
- Run `npm test` at the repository root and `npm test` in `backend/` before pushing.

## Troubleshooting

- Funnel does not start: sign in to the intended Tailscale tailnet on the Windows PC; complete the Funnel approval flow; confirm MagicDNS/HTTPS and the plan's Funnel availability; run `tailscale funnel status` as Administrator.
- Staff see "API unreachable": ensure the PC is online, `Start VFF Tracker` is running, and the shared link has the correct `https://...ts.net` API origin. The website/API origin settings are saved in each browser profile.
- Login works on one farm but not another: verify the farm code, user's farm assignments, assigned work areas, and role in the admin settings.
- API fails to start: inspect `C:\ProgramData\VFFTracker\logs\api-error.log`; confirm port 3000 is not in use.
- Do not disable CORS or authentication to make a connection work. Check the exact Pages origin and API URL instead.


## Role and record protections

The first setup account is created as the initial Superadmin. On an upgrade, if no Superadmin exists, the earliest existing Admin account is promoted automatically; sign in with that account, then verify **Settings → Users & access**. Store receipts require a farm-unique bill number. Records older than 24 hours are locked against edits/deletes for every other role; only Superadmin can override. Clearing operational data is likewise Superadmin-only and asks for two confirmations.

PH Excel import and its production/attendance template are in the Polyhouse export area. Agronomy shows a live out-of-stock report, and the department Packhouse Men/Women attendance values are derived from the Rose packing report.

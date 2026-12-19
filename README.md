# Vibrant Fresh Farms — Fresh Tracker

A responsive, installable farm-tracking PWA with admin/editor/viewer roles, multiple logins, farm isolation, and multi-device sync. This deployment uses **GitHub Pages for the public static frontend** and a **SQLite/Python API on your laptop**, exposed worldwide during laptop run hours through **Tailscale Funnel**.

## Why GitHub Pages can work here

GitHub Pages **can host the frontend**: HTML, CSS, JavaScript, icons and the PWA shell. It cannot run the Python API or provide a shared writable database. That is why the backend runs on your laptop instead. The browser sends authenticated API requests from the Pages site to the laptop's HTTPS Funnel URL.

```text
Phones / computers anywhere
       │  HTTPS
       ├── GitHub Pages: static frontend (public, worldwide)
       │
       └── Tailscale Funnel: stable HTTPS URL (only while laptop + internet are on)
                    │
                    └── Python API + SQLite database on the laptop
```

This is **not unlimited**: the laptop's disk, uptime, CPU, internet connection, browser storage and Tailscale Funnel bandwidth still impose practical limits. But it avoids a metered cloud database quota. For large record histories, the backend now syncs **only changes after the initial snapshot** rather than repeatedly downloading the full history each minute. First-time devices still need an initial data pull. Keep database backups and test restores.

## One-time setup

### A. Put the static app on GitHub Pages

1. If the exact desired address is `https://vibrantfreshfarms-vff.github.io/`, the GitHub personal account name or organization must be exactly `vibrantfreshfarms-vff`, and the repository must be named exactly `vibrantfreshfarms-vff.github.io`. Confirm that name is available and that the account/organization belongs to you. GitHub allows one user/organization Pages site per account. If you instead use a normal project repository, its URL includes the repository path: `https://OWNER.github.io/REPOSITORY/`.
2. For GitHub Pages on GitHub Free, make the repository **public**. The frontend contains no passwords, tokens, database, or signing secret; the app source will be visible.
3. Upload/push this project to the repository's `main` branch. Never upload `backend/.env`, `*.db`, `*.sqlite3`, backups, or farm data. These are excluded by `.gitignore`.
4. In the repository, go to **Settings → Pages** and select **GitHub Actions** as the build/deployment source. The included `.github/workflows/deploy-pages.yml` publishes only the static app files.
5. Note the Pages site address shown in **Settings → Pages**. For the user-site repository above, it should be `https://vibrantfreshfarms-vff.github.io/`. Enter the exact address in the backend setup wizard; the backend restricts browser API calls to that origin. To make the link easy to find on the repository page, edit the repository's **About** panel and set its **Website** field to the Pages URL.

### B. Set up the laptop backend with the wizard

Python 3.10+ is required. The backend has no pip dependencies. Tkinter is used for the desktop wizard (usually included with Windows/macOS Python; on some Linux distributions install the `python3-tk` package).

1. Clone/download the repository onto the laptop.
2. Install [Tailscale](https://tailscale.com/download) on that laptop and sign in. Tailscale Funnel is available on its Free plan; it provides a stable `*.ts.net` address without buying a domain. The first Funnel activation requires browser/admin approval. Funnel is a public endpoint, so keep the app's strong login and do not share the URL unnecessarily.
3. Run the setup wizard:
   - Windows: double-click `Setup-Windows.bat`. An Inno Setup recipe and **Build Windows Setup Installer** GitHub Actions workflow are also included under `installer/` and `.github/workflows/build-windows-installer.yml`; run that workflow to build a downloadable `VibrantFreshTrackerSetup.exe` artifact. This workspace has not built or tested that Windows binary yet.
   - macOS: open `Setup-macOS.command` (if blocked, right-click → Open)
   - Linux: run `./setup-linux.sh`
4. Enter the farm name/code, admin name, username and a strong password, your GitHub Pages URL, and a private data-folder location. The wizard creates the SQLite database and hashes the admin password. It stores only the local JWT signing key/database settings in ignored `backend/.env`; the admin password is not written there. The default database folder is outside the GitHub repository. The backend refuses to start if `SECRET` is missing/short or left at its development default.
5. Start the backend and public tunnel:
   - Windows: double-click `Start-Windows.bat`
   - macOS: open `Start-macOS.command`
   - Linux: run `./start-linux.sh`
6. Keep the launcher window open while the tracker is in use. On first run, approve Funnel if Tailscale asks. The launcher prints the stable `https://…ts.net` URL, creates a SQLite backup, and writes the URL to the ignored `public-api-url.txt` file.

### C. Connect GitHub Pages to the laptop API

1. In GitHub, open **Settings → Secrets and variables → Actions → Variables → New repository variable**.
2. Set the variable name to `VFF_API_BASE` and the value to the exact HTTPS Funnel URL printed by the launcher (no trailing slash). This URL is public configuration, not a secret.
3. In **Actions**, run **Deploy Fresh Tracker frontend to GitHub Pages**. Subsequent frontend changes deploy automatically when pushed to `main`.
4. Open the Pages URL, choose the farm code, and sign in using the admin account created by the wizard. Create editor/viewer logins in the app's Settings area.

No Cloudflare account, D1 database, GitHub PAT, API token, or paid domain is needed for this laptop-hosted setup. GitHub Pages and Tailscale Funnel are separate services with their own terms/limits.

## Daily use

- On Windows, the wizard enables automatic backend startup at that Windows user's sign-in by default. The laptop still needs power and internet, and Windows must sign in. Use `Start-Windows.bat` once during setup to complete the first Tailscale Funnel approval and verify the printed URL. The public site is usable worldwide while the laptop backend and tunnel are running.
- Shut down at the end of the run window if desired. Entries cannot sync while the laptop is off; other devices will show the server as unavailable. The static Pages site remains online, but the shared database does not. If Windows auto-start is enabled, the backend starts at the next sign-in.
- If power or internet drops, remote entry is unavailable until the connection returns. Do not sleep/hibernate the laptop during run hours.
- The launcher creates a local SQLite backup on each startup and retains the latest 30. Copy backups to an external drive or another trusted location regularly; backups on the same laptop do not protect against laptop failure or theft.
- Never copy `backend/.env`, the live database, or backups into the GitHub repository. Rotate the JWT signing key only with a planned restart; changing it invalidates active sessions.

## Data volume and performance notes

SQLite can store far more than a small browser-only demo and is backed by your laptop's free disk space. The API uses indexed dates and an incremental change sequence for multi-device sync, including delete propagation. Frontend devices still keep a local cached copy for offline use, so very large complete histories can eventually exceed browser storage or take time on a first sync. If that happens, the next scaling step is server-side date-range/paged reporting rather than making the laptop faster. Do not describe any free hosting plan as unlimited.

## Local-only use

After running the wizard, the API listens on `127.0.0.1:8000`; the laptop's local browser can use it too. For a simple local test without the wizard:

```bash
export SECRET="$(python3 -c 'import secrets; print(secrets.token_urlsafe(48))')"
export ADMIN_USERNAME=admin
export ADMIN_PASSWORD='choose-a-strong-password'
export DB_PATH="$HOME/VibrantFreshTrackerData/vibrant.db"
python3 backend/server.py
```

Open `http://127.0.0.1:8000`. This direct test does not start a public tunnel.

## Features

- Responsive/mobile-adaptive PWA; installable from supported browsers.
- Multiple users and farm-scoped admin/editor/viewer roles; admins assign each non-admin account to specific polyhouses per farm. Only assigned PHs and their targets appear in that user's interface and config response; production records, reports and exports are filtered, and the API blocks forged reads/writes. The deployed app waits for the backend to revalidate access before showing cached farm data. Admins retain all-PH access.
- Settings, farm configuration, user roles, farm membership and PH access changes are admin-only in both UI and API. Existing non-admin accounts receive no PH access on the one-time schema migration until an admin explicitly assigns their areas. New non-admin users likewise receive only the PHs explicitly selected. Packhouse and department data remain farm-wide under their existing role rules because those records are not tied to a PH.
- Python standard-library API and local SQLite shared source of truth.
- Incremental multi-device sync and deletion propagation; queued writes retry on reconnect.
- Polyhouse fertigation Yes/No; EC/pH to three decimals; humidity/temperature at 9 AM, 12 PM and 4 PM.
- Packhouse, department attendance, date-range reports, CSV/XLSX/PNG/print exports.
- Sign-in rate limiting, scrypt password hashes, signed expiring session tokens, CORS origin allow-list and local-only backend listener.

## Test

```bash
python3 -m py_compile backend/server.py backend/setup_wizard.py backend/launch.py backend/backup.py tests/stress_test.py
python3 tests/stress_test.py
```

The integration suite exercises role access, data isolation, CORS preflight, incremental snapshots/deletions, environmental fields, multiple devices, a 50-client read burst and 500 concurrent record writes. A passing local suite is not the same as a verified public deployment; this repository has not been deployed to your GitHub/Tailscale accounts from this workspace.

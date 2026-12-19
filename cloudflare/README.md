# GitHub-driven, no-cost Cloudflare setup

This configuration keeps source code and CI/CD on GitHub while Cloudflare Workers serves the app/API and D1 stores shared records. This is not GitHub Pages: Pages/GitHub repositories do not provide the persistent API/database needed for authenticated cross-device sync.

## One-time account setup

1. Create a free Cloudflare account and create a **D1 database** named `vibrant-fresh-tracker`.
2. Copy the database ID into `wrangler.jsonc`, replacing `REPLACE_WITH_CLOUDFLARE_D1_DATABASE_ID`.
3. Create a Cloudflare API token restricted to the target account with Workers Scripts edit and D1 edit permissions. In the GitHub repository's **Settings → Secrets and variables → Actions**, add:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   Never commit the token or put it in browser code.
4. Add Worker secrets (via Cloudflare Dashboard **Workers & Pages → service → Settings → Variables and Secrets** or `npx wrangler secret put`):
   - `JWT_SECRET`: a unique random value of at least 32 characters.
   - `BOOTSTRAP_KEY`: another unique one-time setup secret.
5. Push the repo's `main` branch. The included `deploy-cloudflare.yml` applies D1 migrations then deploys Worker + static app assets. Generate/enable the `workers.dev` domain in the service settings.
6. Create the first admin once by POSTing to `https://<workers-domain>/api/setup` with JSON `{ "setup_key":"…", "username":"admin", "password":"a-unique-password-of-12-or-more-characters", "name":"Farm Admin", "farm_name":"Vibrant Fresh Farms LLP", "farm_code":"VFF" }`. Do this from your own machine/secret manager; do not put `setup_key` or admin password in GitHub source. `/api/setup` is permanently closed after the first user exists.
7. Sign in at the Worker domain. Create editor/viewer users in Settings and assign farm access. Revoke the bootstrap key after setup.

## How sync works

- D1 stores password hashes, farm memberships, role records, config and farm records; no farm data is committed to Git history.
- The Worker validates signed 7-day bearer sessions and checks current role + farm membership on every request.
- The app downloads an initial snapshot, then only changed rows/deletion tombstones using a per-farm sync cursor. Local changes remain queued while offline and push on reconnect; record conflicts use `updated_at` last-write-wins.
- The API uses the same endpoints/data objects as the existing app, including the latest fertigation, EC/pH and timed humidity/temperature fields.

GitHub token reminder: GitHub Actions needs a **Cloudflare** deploy token stored as an Actions secret, not a GitHub PAT in the app. Revoke any token ever pasted into chat.

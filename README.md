# Vibrant Fresh Tracker

The Supabase deployment uses Supabase Postgres and Edge Functions for authentication, tracker data, and administration. The frontend is a static GitHub Pages site. It calls the `vff-api` Edge Function; browser roles cannot read or write app tables directly. The Supabase service-role key stays inside Edge Functions and must never be published.

App sign-in keeps the farm-code + username/password workflow. Usernames and salted password hashes are stored in private Supabase tables; sessions are random opaque tokens whose digests are stored in the database. Supabase Auth is not used for app accounts.

## Features and limits

The Edge API handles farm-scoped snapshots and record sync, configuration, Farms and Accounts administration, Agronomy, Store validation, and server-enforced role/farm/area/polyhouse access. Session refresh/logout and fail-closed disconnect behavior are included. Weather needs a protected provider and is unavailable until one is configured. MSN's official partner API requires an assigned `ocid` and API key; the legacy public endpoint is retired, so no unofficial endpoint is used. The Supabase database starts empty; legacy SQLite records are not automatically migrated.

## GitHub upload package

The curated upload bundle is `vff-supabase-github-upload.zip`. It includes the static frontend, Supabase SQL/functions/setup scripts, GitHub Actions, and the security regression test. It intentionally excludes the old `backend/`, Windows installers, and legacy Windows docs from the Supabase deployment package.

Do **not** upload `.env` files, service-role keys, bootstrap tokens, passwords, real farm exports, database files, or project secrets. `supabase-config.js` contains only a project URL and public anon/publishable key; never put a service-role key there.

## Supabase SQL and deployment

Follow [`supabase/README.md`](supabase/README.md). The standalone SQL is also provided as [`SUPABASE_SETUP.sql`](SUPABASE_SETUP.sql), identical to the migration file. At a high level:

1. Create a Supabase project and run `supabase/migrations/20261221_initial.sql` in SQL Editor.
2. Install Supabase CLI, log in, link the project, and deploy both functions:

   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   supabase functions deploy vff-api --no-verify-jwt
   supabase functions deploy bootstrap-admin --no-verify-jwt
   ```

   JWT verification is performed by the Edge Function against app session rows. Bootstrap checks its separate one-time token.
3. In Edge Function Secrets, privately set `VFF_BOOTSTRAP_TOKEN` and `VFF_INITIAL_ADMIN_PASSWORD`. The bootstrap credential is not stored in this repository. Set/confirm the standard Supabase URL and service-role function variables; never expose service-role credentials.
4. Run `supabase/scripts/Bootstrap-Admin.ps1` in PowerShell to create the initial farm and Superadmin. The script prompts for URL, public anon key, farm details, and the bootstrap token; it never prompts for or displays the password.
5. Set the Supabase URL and public anon/publishable key in `supabase-config.js` or the app's setup panel. Then publish the static site.

## GitHub Pages

1. Upload/push the curated package contents to a GitHub repository.
2. In **Settings → Pages**, select **Build and deployment → GitHub Actions**.
3. Push to `main` or run the deploy workflow. It runs the frontend regression test and Deno type-checks for both Edge Functions before publishing.

## Validation

```sh
npm ci
npm test
npx --yes deno check --no-lock supabase/functions/vff-api/index.ts supabase/functions/bootstrap-admin/index.ts
python -m pip install -r tests/requirements.txt
python -m playwright install chromium
python -m http.server 8765 --bind 127.0.0.1 &
python tests/browser_stress_smoke.py
```

Tests use synthetic data and mocked requests. SQL parsing does not replace running the migration on a test Supabase project. No live Supabase deployment or end-to-end test has been performed from this workspace.

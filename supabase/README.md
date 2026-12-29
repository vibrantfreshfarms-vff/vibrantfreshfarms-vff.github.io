# Supabase backend for VFF Tracker

The browser keeps the existing farm-code + username/password sign-in. App accounts are stored in the Supabase database rather than Supabase Auth: usernames live in `vff_profiles`, salted PBKDF2-SHA-256 password hashes in `vff_auth_credentials`, and hashed opaque session tokens in `vff_sessions`. Plaintext passwords are never stored or returned. Supabase Auth email aliases are not used.

## Initial Superadmin

The bootstrap account username is `admin`. Its initial password is supplied only as the Edge Function secret `VFF_INITIAL_ADMIN_PASSWORD`; do not write it into SQL, source files, frontend config, commands, or GitHub. The bootstrap helper prompts for the separate long random `VFF_BOOTSTRAP_TOKEN` without echoing it. Bootstrap is one-time and refuses to run if any profile exists. The first sign-in shows a reminder; the Superadmin can set a new password in **Accounts**. Account creation/password resets require at least 12 characters.

Set both secrets privately in Supabase Dashboard → Edge Functions → Secrets. The bootstrap function accepts a private initial password of 6–200 characters, hashes it before insertion, and does not disclose it in the response. Change the initial credential in Accounts immediately after first sign-in.

## Deploy

1. Create a Supabase project. Run `migrations/20261221_initial.sql` in SQL Editor.
2. Install Supabase CLI, log in, and link the project from this repository:

   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   supabase functions deploy vff-api --no-verify-jwt
   supabase functions deploy bootstrap-admin --no-verify-jwt
   ```

   The gateway does not verify Supabase Auth JWTs because app sessions are database-backed opaque tokens. The API validates every app token against `vff_sessions`; bootstrap validates the one-time token. Both handlers use the server-side service-role key. Never expose that key in browser config.
3. In Supabase Dashboard → Edge Functions → Secrets, confirm Supabase URL and service-role variables are available; set `VFF_BOOTSTRAP_TOKEN` to a long random value and `VFF_INITIAL_ADMIN_PASSWORD` to the private first-use password. Do not put either value in GitHub.
4. Run `supabase/scripts/Bootstrap-Admin.ps1` from Windows PowerShell. It asks for project URL, public anon key, farm details, and the bootstrap token, then creates the initial admin and farm. It never asks for or prints the password.
5. Set the Supabase project URL and public anon/publishable key in `supabase-config.js` or the app's Supabase setup panel. These are public browser values; never use the service-role key.
6. Publish the static site through GitHub Pages. Sign in using the selected farm code, username `admin`, and the private bootstrap password. Change it from Accounts after signing in.

## Security and operations

- RLS is enabled and there are no direct browser table policies. Only Edge Functions, using service-role credentials, access app tables.
- Passwords use 310,000-round PBKDF2-SHA-256 with per-account random salts. The API never stores plaintext password values. Login attempts are rate-limited by HMAC-derived username and source-address buckets; five failures in 15 minutes lock the bucket for 15 minutes.
- Access tokens are random, short-lived opaque values; refresh tokens rotate, and only SHA-256 token digests are stored. Logout removes the session. Password reset revokes other sessions for that account.
- The Edge API enforces farm membership, role, area/polyhouse restrictions, and 24-hour edit/delete windows.
- This creates an empty database. Existing SQLite records are not migrated by these files; back up and plan any migration separately before live operations.
- Weather remains unavailable until a protected provider is configured. MSN's official partner API documentation requires an assigned `ocid` and API key; its old public weather service API was retired. Do not use unofficial reverse-engineered endpoints for farm operations. If MSN grants partner credentials, keep them as server-side Edge Function secrets and implement against the partner documentation: https://helpcenter.msn.com/kb/articles/115-weather-api-documentation . Verify the SQL and functions in a test Supabase project before live farm use; this workspace has no credentials for the project.

## Files

- `migrations/20261221_initial.sql` — schema, hash/session tables, login throttling, restricted grants, and rate-limit functions.
- `functions/vff-api/index.ts` — complete app API, custom credential validation, sessions, and farm operations.
- `functions/bootstrap-admin/index.ts` — protected one-time farm/Superadmin creator; hashes the secret password before storing.
- `scripts/Bootstrap-Admin.ps1` — prompts for public project details and the bootstrap token, never contains the initial password.

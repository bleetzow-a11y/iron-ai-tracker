# Google Health automatic sync

The existing GitHub Pages app remains the frontend. This private Cloudflare Worker handles Google authorization, keeps refresh tokens out of the browser, imports historical runs, and syncs every 15 minutes while the app is closed. A D1 database stores the account, hashed browser sessions, run summaries, coordinate-free TCX exports, and fallback HR readings. Sample parsing and chart calculations run in the browser to keep server CPU use low. The service restricts sign-in to the single Google email you configure. No personal workouts or credentials belong in this repository.

## Setup using your browser

1. Create a [Cloudflare account](https://dash.cloudflare.com/sign-up). In **Workers & Pages**, create a Worker named `iron-ai-health` using the simple Hello World/start-from-code option. Record its HTTPS `workers.dev` URL. This is your **sync service URL**.
2. Open the Worker's code editor. Replace the starter module with the full contents of [`worker.bundle.mjs`](worker.bundle.mjs), then deploy it. This generated file contains everything the service needs; no npm install is required for the dashboard method. If the dashboard offers a Git-only workflow, use the CLI alternative below with this repository.
3. In Cloudflare **D1**, create a database named `iron-ai-health`. Open its **Console**, paste the complete contents of [`schema.sql`](schema.sql), and select **Execute/Run**. Confirm that these six tables exist: `accounts`, `runs`, `run_exports`, `oauth_states`, `tickets`, and `sessions`. In your Worker, add a **D1 database binding**, name the binding exactly `DB`, and select this same database. Attaching an empty database does not create the tables automatically. The schema uses `CREATE TABLE IF NOT EXISTS` and does not delete existing records.
4. Under the Worker's **Settings → Variables and Secrets**, configure:

   | Name | Type | Value |
   |---|---|---|
   | `APP_URL` | Text variable | `https://bleetzow-a11y.github.io/iron-ai-tracker/` |
   | `GOOGLE_CLIENT_ID` | Secret | Your Google web application's Client ID |
   | `GOOGLE_CLIENT_SECRET` | Secret | Its Client secret |
   | `ALLOWED_GOOGLE_EMAIL` | Secret | The personal Google email used in Google Health/Fitbit |
   | `TOKEN_ENCRYPTION_KEY` | Secret | A random 32-byte key encoded as base64 |

   Generate the encryption key using [the browser-only key generator](https://bleetzow-a11y.github.io/iron-ai-tracker/health-sync/keygen.html) once the frontend change is deployed. Copy the result directly into Cloudflare. It is generated locally and not transmitted by that page. Keep this key; changing it makes existing refresh tokens unreadable, requiring reconnection. Do not put secrets into `wrangler.toml`, GitHub Pages settings, source files, chat, or the app's connection URL field.
5. In the Worker's **Settings → Triggers/Cron Triggers**, add `*/15 * * * *`. This invokes its scheduled handler every 15 minutes. Deploy the updated configuration.
6. In [Google Cloud Console](https://console.cloud.google.com/), open the project you used for the connection test. Under **Google Auth Platform → Clients**, edit the **Web application** client. Add this authorized redirect URI, replacing the origin with your Worker URL:

   ```text
   https://iron-ai-health.YOUR-SUBDOMAIN.workers.dev/auth/callback
   ```

   The redirect must match exactly. The OAuth Playground redirect can remain for testing. In **Audience**, keep your personal Google email in the test-user list. Under **Data Access**, retain:

   ```text
   https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly
   https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly
   https://www.googleapis.com/auth/googlehealth.location.readonly
   ```

   The app additionally requests `openid email` to check that the authorized account matches the configured owner.
7. Open Iron AI → **Running → Connection settings**, enter your Worker **origin only** as the sync service URL, and save. Choose **Connect Google Health** and approve access using your allowed Google account. Google returns you to the Running tab. It exchanges a one-time, browser-bound ticket for an app session; Google tokens never enter the frontend.
8. The recent run list should populate first. Select a run to load its details immediately. Older history and remaining readings continue importing in bounded batches. **Sync now** requests another batch. While Running is open, it checks for completed updates; additional historical pages are requested about once a minute until indexing finishes. The server's 15-minute schedule runs independently of the browser.

Google OAuth **Testing** grants can expire after seven days. The app displays **Reconnect needed** if that happens; reconnect to resume. Before relying on this long term, configure the appropriate Google production OAuth publishing/verification status for your intended audience. This is separate from deploying the Worker. The service does not change Google's consent or verification requirements.

## CLI alternative

With Node.js and a current Wrangler 4 installation, from `health-sync`:

```sh
npx wrangler@4 login
npx wrangler@4 d1 create iron-ai-health
```

Copy the returned database ID into `database_id` in `wrangler.toml`, then run:

```sh
npx wrangler@4 d1 execute iron-ai-health --remote --file=schema.sql
npx wrangler@4 secret put GOOGLE_CLIENT_ID
npx wrangler@4 secret put GOOGLE_CLIENT_SECRET
npx wrangler@4 secret put ALLOWED_GOOGLE_EMAIL
npx wrangler@4 secret put TOKEN_ENCRYPTION_KEY
npx wrangler@4 deploy
```

Generate the key locally if preferred:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Then complete Google redirect registration and the connection in steps 6–8. Keep Worker configuration/secret changes in Cloudflare. Never commit `.dev.vars` or `.env` files. For local frontend testing, configure a separate test Worker with `APP_URL=http://localhost:8000/`; the exact origin determines CORS access.

## Data and chart behavior

- Session summaries from Google remain authoritative for total distance, active time, average pace/HR, and ascent. Summing every upward fluctuation in altitude is not used as a replacement climb total.
- The stable `v4` workout TCX export supplies timestamps, distance, heart rate, and altitude for compatible runs. Pace is calculated from cumulative distance in a centered 15-second window. No beta speed endpoint is required.
- GPS coordinates are removed before TCX storage in D1, and the browser parser also discards coordinates from local imports. There is no map. Large exports are split across D1 rows; source versions keep concurrent imports separate. Missing elevation/HR is displayed as missing, not zero. If TCX is unavailable, permitted HR data is read separately and the absent metrics are identified.
- Chart lines use independent, labeled color scales. Elevation is relative to the first recorded altitude. The slider inspects each elapsed second, interpolating neighboring sensor readings across gaps of at most 10 seconds. Longer gaps remain blank. Pace above 30:00/mi is clipped visually; the inspector retains the calculated value and reports stops explicitly.
- The first/last few seconds may have no sensor reading. The app does not extrapolate into those edges. Very long exports are reduced to at most about 20,000 trackpoints for storage and 1,800 chart intervals for rendering.
- Initial history backfill follows Google's page tokens. New/changed runs are checked over an eight-day overlapping window; the entire index is scanned weekly to remove older source deletions. Source edits invalidate cached readings. Detail failures retry later and can be retried on demand. A first import may take several scheduled batches.
- Browser app sessions expire after 30 days and can be revoked immediately by disconnecting. Disconnect revokes the Google grant and deletes that account's server history and browser cache. Local TCX imports are retained until removed separately.
- Imported and cached running history lives in a separate IndexedDB database. Existing strength backups do not include it. Google-synced runs can be downloaded again after reconnecting; keep your original TCX files for manual imports. No running data is passed to OpenAI or strength workout suggestions.

## Verification and updates

From the repository root:

```sh
node --test tests/*.test.cjs tests/*.test.mjs
node health-sync/build.cjs
node --check health-sync/worker.bundle.mjs
```

Tests cover parsing, missing sensors, stops, gaps, summary preservation, OAuth browser binding/replay prevention, owner isolation, encrypted credential round trips, pagination, deletions, fallback HR, revocation, and existing strength behavior. For live validation, connect the configured Worker, select a known run, move the slider, close the app, upload another workout from the watch, and reopen after the next scheduled sync. That last check requires the owner's deployed service and Google authorization.

If source files change, rebuild `worker.bundle.mjs` and redeploy the Worker as well as publishing the frontend. Only app-shell assets enter the PWA service-worker cache; Google requests, health API responses, and credentials do not.

Official references: [Google Health workouts](https://developers.google.com/health/data-types/workouts), [Google OAuth setup](https://developers.google.com/health/setup), [Google web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [Cloudflare Workers](https://developers.cloudflare.com/workers/get-started/dashboard/), [D1 setup](https://developers.cloudflare.com/d1/get-started/), [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/), [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/).

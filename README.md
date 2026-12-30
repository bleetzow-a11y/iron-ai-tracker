# Iron AI Strength Tracker

Iron AI is a mobile-first workout planner and log. Its static Progressive Web App uses vanilla JavaScript, CSS, and Chart.js. Strength history stays on the device. The optional Google Health integration uses a separate private sync service.

## Running history

**Running** shows a selected run's pace, heart rate, and elevation together on one chart. Drag the time slider, use its arrow keys, or tap the chart to see readings at that point. Summary cards show distance, active time, average pace/HR, and total climb when supplied by Google.

Connect Google Health for automatic history imports and 15-minute background syncing after your watch uploads its data. Deploy and configure the private service using the [Google Health sync setup guide](health-sync/README.md), enter its URL in **Running → Connection settings**, and choose **Connect Google Health**. Keep the Google Client secret in the private service. This requires an actual Cloudflare account, a D1 database, Google credentials, and a registered callback URL; publishing the frontend alone does not activate Google sync.

You can also use **Import TCX** to view a saved run immediately. The import stays on this device and discards GPS coordinates. Missing sensor data is identified, and no map or running suggestions are included. Running history is stored separately from strength backups and is never sent with AI workout requests.

## Deploy to GitHub Pages

1. Push the project files to your GitHub repository.
2. Open the repository’s **Settings → Pages**.
3. Choose **Deploy from a branch**, select **main** and **/ (root)**, and save.
4. Open the site URL shown under **Pages** when deployment finishes. Project sites work under the repository path, such as `https://<username>.github.io/iron-ai-tracker/`.
5. Open the deployed site online once so it can cache the app. Use **Install** or **Add to Home Screen** in your browser. On iOS Safari, open **Share → Add to Home Screen**.

To develop locally, run `python3 -m http.server 8000` from the project directory and open `http://localhost:8000`. Service workers require HTTPS or a localhost origin. Opening `index.html` directly from the filesystem skips PWA features.

## Track a session

- **Workout** starts with a demo session. Use **Exercises** beside **Generate** to choose the exact count, which defaults to eight. Change the weight and reps for each set, check off completed sets, and log the workout. Only checked sets count toward progress. Weight is in pounds and dumbbell weight is per dumbbell. A value of 0 represents no added load.
- **Swap** on any exercise to choose a replacement from the local catalog. The list matches your equipment and recognized rules and offers unused alternatives that train the same primary muscle, with close movement matches first. If you’ve logged the replacement before, the swap uses the completed set count from your most recent session with that exercise and the weight and reps from its heaviest set. A first-time replacement keeps the original plan’s sets and reps and uses its own starting load. For one-sided movements, reps are per side.
- **History** charts max load, estimated one-rep max (Epley), or set volume for an exercise. You can also expand a session to review its completed sets and notes.
- **Profile & Rules** saves your experience, goal, schedule, available equipment, and constraints. Demo Mode recognizes common avoid rules and substitutions such as “Replace barbell squats with goblet squats” for exercises in its local catalog. Review generated plans against your preferences and constraints.
- **Settings** controls Demo Mode, the OpenAI model, and weight increments. Export JSON for a portable backup. Import replaces the current local dataset after confirmation. Backups include the active workout and history along with your profile, rules, and settings. The API key is excluded.

## Progression and exercise variety

In **Profile & Rules**, add a rule such as `Progression lifts: Dumbbell Bench Press, Lat Pulldown, Dumbbell Curl, Dumbbell Squat` and list your own lifts by name. Full Body workouts of six to eight exercises with eligible anchors rotate two or three of them and fill the remaining slots with fresh accessories. Accessories from the last two logged workouts are excluded from generation. **Structured Progression** favors familiar movement patterns, while **High Variety** favors changing patterns.

The **Exercises** picker sets the workout size in AI and Demo Mode. An eight-exercise Full Body workout typically uses three eligible core lifts and five fresh accessories. When two core lifts are available, it uses six fresh accessories to reach eight. If the selected equipment, split, and rotation cannot fill the requested count, the app reports the conflict.

Workouts and swaps use dumbbells, bodyweight, and approved machines (pec deck, lat pulldown, seated or chest-supported row, leg press, leg extension, and incline chest press). Cables are limited to abs, triceps, and biceps. Select the equipment you have under **Profile & Rules**. New workouts leave at least one unused swap for the same primary muscle, and dumbbell weights are marked **per DB**. If there are too few distinct exercises to meet the rotation and swap rules, generation reports the conflict.

## OpenAI and offline use

To use OpenAI, add your API key under **Settings**, choose a model, turn off **Demo / Offline Mode**, and save. The default model is `gpt-4o-mini`. You can also choose `gpt-5-nano`. This static app stores the key in browser localStorage and uses it from the browser, so use only a key you’re comfortable storing on your device. The key stays out of the repository, JSON backups, and the service worker cache.

Workout requests send your profile, rules, the last two recorded performances of each named core lift (date, heaviest weight, reps, and whether the target was met), and just the accessory names from the last two workouts. They also send the core and accessory counts and approved exercise options. Local swaps work in either mode without an API request. To send context with the next AI-generated workout, use **Add a reason for future workouts** in the swap dialog. Your next-workout note stays queued through offline sessions and failed requests. Review or remove it under **Profile & Rules**. Full workout logs and session notes stay in localStorage.

The workout header shows whether AI or the local planner generated the workout. If OpenAI returns two invalid plans, the app generates a local workout with the selected exercise count and the same rotation, equipment, and swap requirements. The local planner applies recognized profile rules and keeps one-time notes queued for the next AI workout.

After the service worker caches the app, Demo Mode, set logging, progress charts, saved preferences, and backups work offline. The app loads Chart.js from the CDN and includes the same version in its offline cache. Your records are specific to the browser profile and site origin. Export a backup before clearing site data or switching devices.

## Project structure

- `index.html` and `styles.css` contain the app shell and responsive styles.
- `workouts.js` handles the local workout catalog, API requests, and data validation.
- `app.js` handles the views, session controls, charting, and local storage.
- `manifest.json` and `sw.js` provide installation metadata and offline caching. Bump the cache version in `sw.js` when changing cached files, and update its asset list if paths change.


## Automated verification

[Verify Iron AI](https://github.com/bleetzow-a11y/iron-ai-tracker/actions/workflows/verify.yml) runs on pushes to `main`, pull requests, and manual dispatch. It runs the Node tests, syntax checks, and a check that the dashboard Worker bundle matches its source. A separate Chromium job exercises TCX import, run selection, the combined chart, slider and chart tapping, browser persistence, phone layout, missing sensors, and strength navigation. Its `running-browser-checks` artifact contains screenshots made with synthetic data only. No Google Health credentials or personal workouts are used in CI.

Run the data and sync checks locally with:

```sh
node --test tests/*.test.cjs tests/*.test.mjs
```

For the browser checks, install Python Playwright 1.62.0 and its Chromium browser, then run `python tests/browser-smoke.py`. Live Google authorization and scheduled syncing still require the configured Cloudflare service and the owner's Google consent.

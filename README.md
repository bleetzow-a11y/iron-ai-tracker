# Iron AI Strength Tracker

Iron AI is a mobile-first workout planner and log. It runs as a static Progressive Web App with vanilla JavaScript, Tailwind CSS, and Chart.js. There is no build step or server-side storage.

## Deploy to GitHub Pages

1. Push the project files to your GitHub repository.
2. Open the repository’s **Settings → Pages**.
3. Choose **Deploy from a branch**, select **main** and **/ (root)**, and save.
4. Open the site URL shown under **Pages** when deployment finishes. Project sites work under the repository path, such as `https://<username>.github.io/iron-ai-tracker/`.
5. Open the deployed site online once so it can cache the app. Use **Install** or **Add to Home Screen** in your browser. On iOS Safari, open **Share → Add to Home Screen**.

To develop locally, run `python3 -m http.server 8000` from the project directory and open `http://localhost:8000`. Service workers require HTTPS or a localhost origin. Opening `index.html` directly from the filesystem skips PWA features.

## Track a session

- **Workout** starts with a demo session. Change the weight and reps for each set, check off completed sets, and log the workout. Only checked sets count toward progress. Weight is in pounds and dumbbell weight is per dumbbell. A value of 0 represents no added load.
- **History** charts max load, estimated one-rep max (Epley), or set volume for an exercise. You can also expand a session to review its completed sets and notes.
- **Profile & Rules** saves your experience, goal, schedule, available equipment, and constraints. Demo Mode recognizes common avoid rules and substitutions such as “Replace barbell squats with goblet squats” for exercises in its local catalog. Review generated plans against your preferences and constraints.
- **Settings** controls Demo Mode, the OpenAI model, and weight increments. Export JSON for a portable backup. Import replaces the current local dataset after confirmation. Backups include the active workout and history along with your profile, rules, and settings. The API key is excluded.

## OpenAI and offline use

To use OpenAI, add your API key under **Settings**, choose a model, turn off **Demo / Offline Mode**, and save. The default model is `gpt-4o-mini`. You can also choose `gpt-5-nano`. This static app stores the key in browser localStorage and uses it from the browser, so use only a key you’re comfortable storing on your device. The key stays out of the repository, JSON backups, and the service worker cache.

Workout requests send your profile, rules, and compact summaries of at most two recent workouts. A swap request also includes details of that exercise, names already in the session, and the reason you entered. Full workout logs and workout notes stay in localStorage.

After the service worker caches the app, Demo Mode, set logging, progress charts, saved preferences, and backups work offline. The app loads Chart.js from the CDN and includes the same version in its offline cache. Your records are specific to the browser profile and site origin. Export a backup before clearing site data or switching devices.

## Project structure

- `index.html` and `styles.css` contain the app shell and responsive styles.
- `workouts.js` handles the local workout catalog, API requests, and data validation.
- `app.js` handles the views, session controls, charting, and local storage.
- `manifest.json` and `sw.js` provide installation metadata and offline caching. Bump the cache version in `sw.js` when changing cached files, and update its asset list if paths change.

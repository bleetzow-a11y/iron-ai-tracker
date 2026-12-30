/* View rendering and interactions. User and model strings are escaped before HTML insertion. */
'use strict';

const dataKey = 'iron-ai-tracker.v1';
const apiKeyName = 'iron-ai-tracker.openai-key';
const iconPaths = {
  running: '<circle cx="15" cy="4" r="2"/><path d="m12 8 4 4 4 1M8 10l4-2-2 7 4 3v4M10 15l-4 5H2"/>',
  dumbbell: '<path d="M6 7v10m3-12v14m6-14v14m3-12v10M9 12h6M3 10v4m18-4v4"/>',
  chart: '<path d="M3 3v17h18M7 14l4-4 4 2 5-6m-4 0h4v4"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M4.5 20v-1.5a4 4 0 0 1 4-4h7a4 4 0 0 1 4 4V20"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M10 2h4l.8 2.7 2.4 1.4 2.7-.7 2 3.5-1.9 2v2.8l1.9 2-2 3.5-2.7-.7-2.4 1.4L14 22h-4l-.8-2.1-2.4-1.4-2.7.7-2-3.5 1.9-2v-2.8l-1.9-2 2-3.5 2.7.7 2.4-1.4z"/>',
  bolt: '<path d="m13 2-9 12h7l-1 8 10-12h-7l1-8z"/>',
  arrows: '<path d="M3 7h17m-4-4 4 4-4 4m5 6H4m4-4-4 4 4 4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  note: '<path d="M5 3h11l3 3v15H5zM8 10h8m-8 4h8m-8 4h5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v5h16v-5"/>'
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name]}</svg>`;
const byId = id => document.getElementById(id);
const escapeHTML = value => String(value).replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);
const options = (choices, selected) => choices.map(choice => {
  const [value, label] = Array.isArray(choice) ? choice : [choice, choice];
  return `<option value="${escapeHTML(value)}"${value === selected ? ' selected' : ''}>${escapeHTML(label)}</option>`;
}).join('');
const pretty = value => new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
const dayLabel = date => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(date));
const exerciseKey = name => Training.normalize(name);
const workoutCounts = Array.from({ length: Training.maxExercises }, (_, index) => index + 1);
const workoutSourceMessages = {
  ai: 'AI-generated workout.',
  'local-fallback': 'Workout generated locally after an AI issue.',
  demo: 'Workout generated locally in Demo Mode.'
};
let state = Training.defaultState();
let storageError;
let hasStoredState = false;
try {
  const saved = localStorage.getItem(dataKey);
  hasStoredState = saved !== null;
  if (saved) state = Training.readState(JSON.parse(saved));
} catch {
  storageError = 'Saved data could not be loaded. You can restore an Iron AI backup in Settings.';
}

let activeTab = '';
let busy = false;
let chart;
let selectedExercise = '';
let metric = 'weight';
let swappingId = null;
let swapOptions = [];
let finishResult = '';
let installPrompt;
let toastTimer;
let keyVisible = false;
let developerTest = { enabled: false, lift: 'Dumbbell Bench Press', sets: 3, reps: 8, weight: 135, completedSets: 2, lastCompletedReps: 7 };
const dialog = byId('swap-dialog');
dialog.setAttribute('aria-labelledby', 'swap-heading');

function notify(message) {
  clearTimeout(toastTimer);
  byId('toast').textContent = message;
  toastTimer = setTimeout(() => { byId('toast').textContent = ''; }, 6200);
}

function commit(next) {
  try {
    localStorage.setItem(dataKey, JSON.stringify(next));
    state = next;
    return true;
  } catch {
    notify('Browser storage could not save this change. Free some space or check storage permissions, then try again.');
    return false;
  }
}

function apiKey() {
  try { return localStorage.getItem(apiKeyName) ?? ''; }
  catch { return ''; }
}

if (!hasStoredState && !storageError) {
  state.draft = Training.demoWorkout(state);
  commit(state);
}

document.querySelectorAll('[data-icon]').forEach(element => { element.innerHTML = icon(element.dataset.icon); });

function renderMode() {
  byId('mode-indicator').innerHTML = `<span class="mode-dot"></span>${state.settings.demo ? 'Demo mode' : 'OpenAI mode'}`;
}

function pageHeading(title, description) {
  return `<div class="page-heading"><h1>${title}</h1><p>${description}</p></div>`;
}

function weightOptions(plan, selected) {
  const increment = state.settings.increment;
  const standard = Array.from({ length: Math.floor(315 / increment) + 1 }, (_, index) => index * increment);
  const highLoads = Array.from({ length: 35 }, (_, index) => 325 + index * 25);
  // Include small adjustments around the suggested load even when it is outside the standard range.
  const nearby = Array.from({ length: 17 }, (_, index) => plan + (index - 8) * increment);
  const weights = [...new Set([...standard, ...highLoads, ...nearby, plan, selected])]
    .filter(value => value >= 0 && value <= 2000).sort((first, second) => first - second);
  return options(weights.map(value => [value, pretty(value)]), selected);
}

function exerciseCard(exercise) {
  const { plan, actual, id } = exercise;
  const perDumbbell = Training.isDumbbell(plan.name);
  return `<article class="card exercise" data-exercise="${escapeHTML(id)}">
    <div class="exercise-top">
      <div class="exercise-mark">${icon('dumbbell')}</div>
      <div class="exercise-title"><h3>${escapeHTML(plan.name)}</h3>
      <p class="exercise-target">Target <strong>${plan.sets} × ${plan.reps}</strong> · <strong>${plan.weight ? pretty(plan.weight) + (perDumbbell ? ' lb per DB' : ' lb') : 'No added weight'}</strong></p></div>
      <button class="button ghost swap" type="button" data-action="swap" aria-label="Swap ${escapeHTML(plan.name)} or report an issue" ${busy ? 'disabled' : ''}>${icon('arrows')} Swap</button>
    </div>
    <p class="rationale">${icon('bolt')}${escapeHTML(plan.rationale)}</p>
    <div class="set-grid set-head" aria-hidden="true"><span>Set</span><span>Weight (lb)${perDumbbell ? ' <small class="weight-unit">per DB</small>' : ''}</span><span>Reps</span><span>Done</span><span></span></div>
    ${actual.map((set, index) => `<div class="set-grid set-row${set.done ? ' done' : ''}" data-set="${index}">
      <span class="set-number">${String(index + 1).padStart(2, '0')}</span>
      <select data-field="weight" aria-label="${escapeHTML(plan.name)} set ${index + 1} weight in pounds${perDumbbell ? ' per dumbbell' : ''}">${weightOptions(plan.weight, set.weight)}</select>
      <select data-field="reps" aria-label="${escapeHTML(plan.name)} set ${index + 1} reps">${options(Array.from({ length: Training.maxReps }, (_, item) => item + 1), set.reps)}</select>
      <label class="check-control"><input type="checkbox" data-field="done" aria-label="Mark ${escapeHTML(plan.name)} set ${index + 1} done"${set.done ? ' checked' : ''}><span class="check-visual">${icon('check')}</span></label>
      <button class="icon-button" type="button" data-action="remove-set" aria-label="Remove set ${index + 1}" ${actual.length === 1 ? 'disabled' : ''}>${icon('x')}</button>
    </div>`).join('')}
    <button class="add-set" type="button" data-action="add-set" ${actual.length === Training.maxSets ? 'disabled' : ''}>${icon('plus')} Add set</button>
  </article>`;
}

function generationControls(id, label) {
  return `<div class="generation-controls">
    <div class="generation-count">
      <label for="${id}">Exercises</label>
      <select id="${id}" data-workout-count ${busy ? 'disabled' : ''}>${options(workoutCounts, state.exerciseCount)}</select>
    </div>
    <button class="button primary" type="button" data-action="generate" ${busy ? 'disabled' : ''}>${icon('bolt')} ${busy ? 'Generating…' : label}</button>
  </div>`;
}

function renderWorkout() {
  const workout = state.draft;
  const sourceMessage = workoutSourceMessages[workout?.source];
  byId('workout').innerHTML = `<div class="hero">
    <div class="hero-copy">
      <div class="eyebrow">${icon('bolt')} Strength training</div>
      <h1>Workout<br><span>Tracker</span></h1>
      <p>Plan your session, log your sets, and see how your strength changes over time.</p>
      ${generationControls('workout-count', finishResult ? 'Generate next workout' : 'Generate workout')}
    </div>
  </div>
  <div class="card quick-controls">
    <div><label for="quick-split">Training split</label><select id="quick-split">${options(Object.keys(Training.splits), state.profile.split)}</select></div>
    <div><label for="quick-split-day">Next workout in split</label><select id="quick-split-day">${options(Training.splitDays(state.profile.split), Training.currentSplitDay(state.profile))}</select></div>
    <div><label for="quick-variety">Variety mode</label><select id="quick-variety">${options(['Structured Progression', 'High Variety'], state.profile.varietyMode)}</select></div>
    <p class="field-help">The workout selection advances automatically when you log a session. You can also choose a different day here before generating your next workout.</p>
  </div>
  <div class="session-layout">
    <div>
      ${workout ? `<div class="session-heading">
        <div><h2 class="section-title">${escapeHTML(workout.title)}</h2>
        ${sourceMessage ? `<p class="generation-source">${sourceMessage}</p>` : '<p class="muted">Current workout</p>'}</div>
      </div>
      ${workout.exercises.map(exerciseCard).join('')}` :
      `<div class="card ${finishResult ? 'finish-result' : 'empty'}">
        <h2 class="section-title">${finishResult ? 'Workout logged' : 'Start a session'}</h2>
        <p class="muted">${finishResult ? escapeHTML(finishResult) + ' is saved in History.' : 'Generate a workout using your profile, equipment, and rules.'}</p>
        ${generationControls('next-workout-count', 'Generate next workout')}
      </div>`}
    </div>
    <aside class="sidebar" aria-label="Session information">
      ${workout ? `<section class="card overview">
        <h2 class="side-title">${icon('list')} Session overview</h2>
        <div class="progress-row"><div id="progress-ring" class="progress-ring"><span id="progress-percent"></span></div>
        <div class="progress-copy"><strong id="progress-count"></strong><span class="muted">Session progress</span></div></div>
        <div class="stats">
          <div class="stat"><strong>${workout.exercises.length}</strong><span>Exercises</span></div>
          <div class="stat"><strong id="total-sets"></strong><span>Total sets</span></div>
        </div>
      </section>
      <section class="card notes">
        <label class="side-title" for="workout-notes">${icon('note')} Workout notes</label>
        <textarea id="workout-notes" maxlength="1500" rows="3" placeholder="How did the session feel?">${escapeHTML(workout.notes)}</textarea>
      </section>` : ''}
    </aside>
    ${workout ? `<button class="button primary finish" type="button" data-action="finish" ${busy ? 'disabled' : ''}>${icon('check')} Finish &amp; Log Workout</button>` : ''}
  </div>`;
  renderProgress();
}

function renderProgress() {
  if (!state.draft || !byId('progress-ring')) return;
  const sets = state.draft.exercises.flatMap(exercise => exercise.actual);
  const done = sets.filter(Training.completed).length;
  const percentage = Math.round(done / sets.length * 100);
  byId('progress-ring').style.setProperty('--progress', `${percentage}%`);
  byId('progress-percent').textContent = `${percentage}%`;
  byId('progress-count').textContent = `${done} of ${sets.length} sets complete`;
  byId('total-sets').textContent = sets.length;
}

function renderProfile() {
  const profile = state.profile;
  byId('profile').innerHTML = `${pageHeading('Profile &amp; Rules', 'Save what you’re training for and what your workouts should avoid.')}
  <div class="page-grid">
    <section class="card page-card">
      <h2>Training preferences</h2>
      <form id="profile-form">
        <div class="field-grid">
          <div><label for="level">Experience</label><select id="level" name="level">${options(Training.levels, profile.level)}</select></div>
          <div><label for="goal">Goal</label><select id="goal" name="goal">${options(Training.goals, profile.goal)}</select></div>
          <div><label for="days">Days per week</label><select id="days" name="days">${options([1, 2, 3, 4, 5, 6, 7], profile.days)}</select></div>
          <div><label for="training-split">Training split</label><select id="training-split" name="split">${options(Object.keys(Training.splits), profile.split)}</select></div>
          <div><label for="variety-mode">Variety mode</label><select id="variety-mode" name="varietyMode">${options(['Structured Progression', 'High Variety'], profile.varietyMode)}</select></div>
          <p class="field-help split-help">Next workout in rotation: <strong>${escapeHTML(Training.currentSplitDay(profile))}</strong>. The rotation advances after a workout is logged.</p>
        </div>
        <p class="field-label">Available equipment</p>
        <div class="field-checks">${Training.equipment.map(item => `<label><input type="checkbox" name="equipment" value="${item}" ${profile.equipment.includes(item) ? 'checked' : ''}>${item}</label>`).join('')}</div>
        <p class="field-help">Approved machines include pec deck, lat pulldown, seated or chest-supported row, leg press, leg extension, and incline chest press. Cables are reserved for abs, triceps, and biceps.</p>
        <button type="submit" class="button primary">Save preferences</button>
      </form>
    </section>
    <section class="card page-card">
      <h2>Rules &amp; substitutions</h2>
      <p>Track lifts with a rule like <strong>Progression lifts: Dumbbell Bench Press, Leg Press</strong>.</p>
      <form id="rule-form" class="rule-form">
        <div><label for="rule-input">Add a rule</label><textarea id="rule-input" required maxlength="330" rows="2" placeholder="Avoid overhead press, or replace barbell squats with goblet squats."></textarea></div>
        <div><button class="button secondary" type="submit">${icon('plus')} Add rule</button></div>
      </form>
      ${state.rules.length ? `<ul class="rule-list">${state.rules.map((rule, index) => `<li><span>${escapeHTML(rule)}</span><button class="icon-button" type="button" data-action="remove-rule" data-index="${index}" aria-label="Remove rule ${index + 1}">${icon('x')}</button></li>`).join('')}</ul>` : '<p>No saved rules yet.</p>'}
    </section>
    <section class="card page-card" id="next-workout-feedback" hidden></section>
  </div>`;
  renderQueuedFeedback();
}

function renderQueuedFeedback() {
  const section = byId('next-workout-feedback');
  if (!section) return;
  const queued = state.nextWorkoutFeedback;
  section.hidden = !queued.length;
  section.innerHTML = queued.length ? `<h2>Next AI workout</h2>
    <p>These notes are sent with your next OpenAI workout request and cleared when the workout is saved.</p>
    <ul class="rule-list">${queued.map(({ exercise, reason }, index) => `<li>
      <span><strong>${escapeHTML(exercise)}</strong><br>${escapeHTML(reason)}</span>
      <button class="icon-button" type="button" data-action="remove-feedback" data-index="${index}" aria-label="Remove note for ${escapeHTML(exercise)}" ${busy ? 'disabled' : ''}>${icon('x')}</button>
    </li>`).join('')}</ul>` : '';
}

function renderSettings() {
  const settings = state.settings;
  byId('settings').innerHTML = `${pageHeading('Settings', 'Choose how workouts are generated and manage your data.')}
  <div class="page-grid">
    <section class="card page-card">
      <h2>Workout generation</h2>
      <form id="settings-form" class="stack">
        <label class="toggle-label"><input type="checkbox" name="demo"${settings.demo ? ' checked' : ''}> Demo / Offline Mode</label>
        <div>
          <label for="api-key">OpenAI API key</label>
          <div class="button-row key-row"><input id="api-key" name="key" type="${keyVisible ? 'text' : 'password'}" value="${escapeHTML(apiKey())}" placeholder="sk-…" autocomplete="off" spellcheck="false"><button class="button secondary" type="button" data-action="show-key">${keyVisible ? 'Hide' : 'Show'}</button></div>
          <p class="field-help">Saved in this browser and sent directly to OpenAI in AI mode.</p>
        </div>
        <div class="field-grid">
          <div><label for="model">Model</label><select id="model" name="model">${options(Training.models.map(model => [model, ({ 'gpt-5-mini': 'gpt-5-mini — balanced speed, cost & quality', 'gpt-4o-mini': 'gpt-4o-mini — fast, low cost', 'gpt-5-nano': 'gpt-5-nano — fastest, lowest cost', 'gpt-4.1': 'gpt-4.1 — higher quality, more capable' })[model]]), settings.model)}</select></div>
          <div><label for="increment">Weight increments</label><select id="increment" name="increment">${options([[2.5, '2.5 lb'], [5, '5 lb']], settings.increment)}</select></div>
        </div>
        <div><button class="button primary" type="submit">Save settings</button></div>
      </form>
    </section>
    <div class="stack">
      <section class="card page-card">
        <h2>Local backup</h2>
        <p>Download your profile, rules, pending notes, current workout, and history. Import a backup to restore them in this browser.</p>
        <div class="button-row">
          <button class="button secondary" type="button" data-action="export">${icon('download')} Export JSON</button>
          <button class="button secondary" type="button" data-action="import" ${busy ? 'disabled' : ''}>${icon('upload')} Import JSON</button>
          <input id="import-file" type="file" accept=".json,application/json" hidden>
        </div>
      </section>
<section class="card page-card developer-test">
        <h2>Developer mode · missed core lift</h2>
        <p>Generate a temporary missed-lift scenario to test accessory recommendations. The simulated workout is sent only with the AI request and is never saved to History, your current workout, or backups.</p>
        <form id="developer-test-form" class="stack">
          <label class="toggle-label"><input type="checkbox" name="enabled"${developerTest.enabled ? ' checked' : ''}> Enable simulated missed lift for the next generation</label>
          <div class="field-grid">
            <div><label for="test-lift">Core / progression lift</label><input id="test-lift" name="lift" maxlength="90" required value="${escapeHTML(developerTest.lift)}"></div>
            <div><label for="test-weight">Target weight (lb)</label><input id="test-weight" name="weight" type="number" min="0" max="2000" step="2.5" required value="${developerTest.weight}"></div>
            <div><label for="test-sets">Target sets</label><input id="test-sets" name="sets" type="number" min="1" max="${Training.maxSets}" required value="${developerTest.sets}"></div>
            <div><label for="test-reps">Target reps per set</label><input id="test-reps" name="reps" type="number" min="1" max="${Training.maxReps}" required value="${developerTest.reps}"></div>
            <div><label for="test-completed">Sets completed</label><input id="test-completed" name="completedSets" type="number" min="1" max="${developerTest.sets}" required value="${developerTest.completedSets}"></div>
            <div><label for="test-last-reps">Reps on last completed set</label><input id="test-last-reps" name="lastCompletedReps" type="number" min="1" max="${developerTest.reps}" required value="${developerTest.lastCompletedReps}"></div>
          </div>
          <p class="field-help">Example: target 3 × 8 at 135 lb, complete 2 sets with the last completed set at 7 reps to simulate an incomplete target.</p>
          <div><button class="button secondary" type="submit">Save test setup</button></div>
        </form>
      </section>
      <section class="card page-card">
        <h2>Install app</h2>
        <p>${window.matchMedia('(display-mode: standalone)').matches ? 'Iron AI is open as an installed app.' : 'Use your browser’s Install or Add to Home Screen option.'}</p>
        ${installPrompt ? '<button class="button primary" type="button" data-action="install">Install Iron AI</button>' : ''}
      </section>
    </div>
  </div>`;
}

const metrics = {
  weight: { label: 'Max weight (lb)', value: sets => Math.max(...sets.map(set => set.weight)) },
  estimate: { label: 'Estimated 1RM (lb)', value: sets => Math.max(...sets.map(set => set.reps === 1 ? set.weight : set.weight * (1 + set.reps / 30))) },
  volume: { label: 'Total volume (lb)', value: sets => sets.reduce((sum, set) => sum + set.weight * set.reps, 0) }
};

function performedExercises() {
  const names = new Map();
  for (const workout of state.history) {
    for (const exercise of workout.exercises) {
      if (exercise.actual.length && !names.has(exerciseKey(exercise.plan.name))) names.set(exerciseKey(exercise.plan.name), exercise.plan.name);
    }
  }
  return [...names.entries()].sort((first, second) => first[1].localeCompare(second[1]));
}

function renderHistory() {
  chart?.destroy();
  chart = null;
  const exercises = performedExercises();
  if (!exercises.some(([key]) => key === selectedExercise)) selectedExercise = exercises[0]?.[0] ?? '';
  byId('history').innerHTML = `${pageHeading('History', 'Review your completed sessions and progress by exercise.')}
  <div class="page-grid history-grid">
    <section class="card page-card">
      <h2>Exercise progress</h2>
      ${exercises.length ? `<div class="chart-controls">
        <div><label for="chart-exercise">Exercise</label><select id="chart-exercise">${options(exercises, selectedExercise)}</select></div>
        <div><label for="chart-metric">Metric</label><select id="chart-metric">${options(Object.entries(metrics).map(([key, value]) => [key, value.label]), metric)}</select></div>
      </div><div class="chart-area"><canvas id="progress-chart" role="img"></canvas></div>
      <div id="chart-fallback" class="chart-fallback"></div>` : '<p>Log a workout to see your exercise progress here.</p><a class="button secondary" href="#workout">Go to workout</a>'}
    </section>
    <section class="card page-card">
      <h2>Past workouts</h2>
      ${state.history.length ? `<div class="session-list">${state.history.map((workout, index) => `<details ${index === 0 ? 'open' : ''}>
        <summary>${escapeHTML(workout.title)}<small>${dayLabel(workout.date)} · ${workout.exercises.flatMap(item => item.actual).length} sets logged</small></summary>
        <ul>${workout.exercises.filter(exercise => exercise.actual.length).map(exercise => `<li>${escapeHTML(exercise.plan.name)}
        <span>${exercise.actual.map(set => `${set.reps} reps × ${pretty(set.weight)} lb`).join(' · ')}</span></li>`).join('')}</ul>
        ${workout.notes.trim() ? `<p>${escapeHTML(workout.notes)}</p>` : ''}
      </details>`).join('')}</div>` : '<p>Your logged workouts will appear here.</p>'}
    </section>
  </div>`;
  if (exercises.length) renderChart();
}

function renderChart() {
  const canvas = byId('progress-chart');
  const fallback = byId('chart-fallback');
  const series = [...state.history].reverse().flatMap(workout => {
    const sets = workout.exercises.filter(exercise => exerciseKey(exercise.plan.name) === selectedExercise).flatMap(exercise => exercise.actual);
    return sets.length ? [{ date: dayLabel(workout.date), value: metrics[metric].value(sets) }] : [];
  });
  const values = series.map(point => `${point.date}: ${pretty(point.value)} lb`);
  canvas.setAttribute('aria-label', `${metrics[metric].label}. ${values.join('; ')}`);
  if (!window.Chart) {
    canvas.parentElement.hidden = true;
    fallback.innerHTML = values.map(value => `<span>${escapeHTML(value)}</span>`).join('');
    return;
  }
  canvas.parentElement.hidden = false;
  fallback.replaceChildren();
  chart?.destroy();
  chart = new Chart(canvas, {
    type: 'line',
    data: { labels: series.map(point => point.date), datasets: [{
      label: metrics[metric].label, data: series.map(point => point.value), borderColor: '#53dfa5',
      backgroundColor: '#53dfa526', pointBackgroundColor: '#c1f65a', pointRadius: 4, pointHoverRadius: 6, tension: .24, fill: true
    }] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      plugins: { legend: { display: false } },
      scales: { y: { beginAtZero: true, ticks: { color: '#a3afa5', maxTicksLimit: 6 }, grid: { color: '#344137' } },
        x: { ticks: { color: '#a3afa5', maxTicksLimit: 5 }, grid: { display: false } } }
    }
  });
}

const renderers = { workout: renderWorkout, history: renderHistory, running: () => { void RunningPage.mount(); }, profile: renderProfile, settings: renderSettings };

function navigate() {
  const requested = location.hash.slice(1).split('?')[0];
  const tab = Object.hasOwn(renderers, requested) ? requested : 'workout';
  if (tab !== activeTab) window.scrollTo(0, 0);
  if (activeTab === 'running' && tab !== 'running') RunningPage.unmount();
  if (activeTab === 'history' && tab !== 'history') {
    chart?.destroy();
    chart = null;
  }
  activeTab = tab;
  keyVisible = false;
  document.querySelectorAll('.view').forEach(view => { view.hidden = view.id !== tab; });
  document.querySelectorAll('[data-tab]').forEach(link => {
    if (link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  renderMode();
  renderers[tab]();
}

function working(value) {
  busy = value;
  document.querySelectorAll('[data-workout-count], [data-action="generate"], [data-action="swap"], [data-action="finish"], [data-action="import"], [data-action="remove-feedback"]').forEach(control => { control.disabled = value; });
}

function simulatedMiss(test) {
  const actual = Array.from({ length: test.sets }, (_, index) => ({
    weight: test.weight,
    reps: index === test.completedSets - 1 ? test.lastCompletedReps : test.reps,
    done: index < test.completedSets
  }));
  return {
    id: 'developer-test-missed-core-lift',
    title: 'DEVELOPER TEST · simulated missed lift',
    notes: '', source: 'demo', date: new Date().toISOString(),
    exercises: [{
      id: 'developer-test-exercise',
      plan: { name: test.lift, sets: test.sets, reps: test.reps, weight: test.weight,
        rationale: 'Temporary developer test data; not a real workout.' },
      actual
    }]
  };
}

async function generate() {
  if (busy) return;
  if (developerTest.enabled && state.settings.demo) {
    notify('Turn off Demo / Offline Mode in Settings to test AI missed-lift support.');
    return;
  }
  const draft = state.draft;
  const hasEdits = draft?.exercises.some(({ plan, actual }) => actual.length !== plan.sets ||
    actual.some(set => set.done || set.weight !== plan.weight || set.reps !== plan.reps));
  if (draft && (draft.notes.trim() || hasEdits) &&
      !confirm('Replace the current workout and its unlogged sets or notes?')) return;
  working(true);
  const buttons = [...byId('workout').querySelectorAll('[data-action="generate"]')];
  const labels = buttons.map(button => button.innerHTML);
  buttons.forEach(button => { button.textContent = 'Generating…'; });
  try {
    const snapshot = state;
    const requestState = developerTest.enabled ? {
      ...snapshot,
      rules: snapshot.rules.concat('Core lifts: ' + developerTest.lift),
      history: [simulatedMiss(developerTest), ...snapshot.history]
    } : snapshot;
    const workout = snapshot.settings.demo ? Training.demoWorkout(snapshot) :
      await Training.requestAI(requestState, apiKey());
    if (draft && JSON.stringify(draft) !== JSON.stringify(state.draft)) throw new Error('Your current workout changed while the request was running. Generate again when ready.');
    const nextWorkoutFeedback = workout.source === 'ai' ?
      state.nextWorkoutFeedback.filter(note => !snapshot.nextWorkoutFeedback.includes(note)) : state.nextWorkoutFeedback;
    if (commit({ ...state, draft: workout, nextWorkoutFeedback })) {
      renderQueuedFeedback();
      finishResult = '';
      if (activeTab === 'workout') {
        renderWorkout();
        byId('workout').querySelector('.session-heading')?.scrollIntoView({ block: 'nearest' });
      }
      notify(workoutSourceMessages[workout.source] +
        (workout.source === 'local-fallback' && nextWorkoutFeedback.length ? ' Your AI notes are still queued.' : ''));
    }
  } catch (error) {
    notify(error.message);
  } finally {
    working(false);
    buttons.forEach((button, index) => { button.innerHTML = labels[index]; });
    if (activeTab === 'workout' && buttons.some(button => !button.isConnected)) renderWorkout();
  }
}

function finishWorkout() {
  const workout = state.draft;
  if (busy || !workout) return;
  const exercises = workout.exercises.map(exercise => ({
    ...exercise, actual: exercise.actual.filter(Training.completed)
  }));
  if (!exercises.some(exercise => exercise.actual.length)) {
    notify('Mark at least one set done before logging the workout.');
    return;
  }
  const logged = { ...workout, exercises, date: new Date().toISOString() };
  if (commit({ ...state, profile: { ...state.profile, splitIndex: Training.nextSplitIndex(state.profile) }, history: [logged, ...state.history], draft: null })) {
    finishResult = workout.title;
    renderWorkout();
    notify('Workout logged.');
  }
}

function changeExercise(id, update) {
  if (!state.draft) return false;
  return commit({
    ...state,
    draft: { ...state.draft, exercises: state.draft.exercises.map(exercise => exercise.id === id ? update(exercise) : exercise) }
  });
}

function addRule(rule) {
  if (state.rules.length >= 30) throw new Error('Remove a saved rule before adding another.');
  if (state.rules.some(item => item.toLowerCase() === rule.toLowerCase())) throw new Error('That rule is already saved.');
  return commit({ ...state, rules: [...state.rules, rule] });
}

function openSwap(card) {
  const exercise = state.draft?.exercises.find(item => item.id === card.dataset.exercise);
  if (!exercise || busy) return;
  swappingId = exercise.id;
  swapOptions = Training.swapAlternatives(state, exercise.plan.name, state.draft.exercises.map(item => item.plan.name));
  const list = byId('swap-options');
  list.innerHTML = swapOptions.map(({ entry, match }, index) => `<li>
    <button class="swap-choice" type="button" data-action="choose-swap" data-index="${index}">
      <span><strong>${escapeHTML(entry.name)}</strong>
      <small>${escapeHTML(match)}</small>
      <small>${escapeHTML([...entry.requires, entry.sides].filter(Boolean).join(' · '))}</small></span>
      ${icon('arrows')}
    </button>
  </li>`).join('');
  list.hidden = !swapOptions.length;
  byId('swap-empty').hidden = !!swapOptions.length;
  byId('swap-form').reset();
  byId('swap-reason-panel').open = false;
  byId('swap-exercise').textContent = `Alternatives for ${exercise.plan.name}`;
  byId('swap-feedback').textContent = '';
  dialog.showModal();
  dialog.scrollTop = 0;
  list.scrollTop = 0;
}

function chooseSwap(index) {
  const exercise = state.draft?.exercises.find(item => item.id === swappingId);
  const choice = swapOptions[index];
  if (!exercise || !choice || busy || !dialog.open) return;
  if (exercise.actual.some(Training.completed) && !confirm('Replace this exercise and discard its completed sets?')) return;
  const replacement = Training.replacementExercise(state, exercise.plan, choice.entry);
  if (changeExercise(exercise.id, () => replacement)) {
    dialog.close();
    renderWorkout();
    document.querySelector(`[data-exercise="${CSS.escape(replacement.id)}"] [data-action="swap"]`)?.focus({ preventScroll: true });
    notify(`Swapped in ${replacement.plan.name}.`);
  }
}

function submitSwap(event) {
  event.preventDefault();
  const exercise = state.draft?.exercises.find(item => item.id === swappingId);
  if (!exercise || busy) return;
  const reason = byId('swap-reason').value.trim();
  const feedback = byId('swap-feedback');
  if (!reason) { feedback.textContent = 'Enter a reason.'; return; }
  const name = exercise.plan.name;
  try {
    if (event.submitter?.value === 'rule') {
      if (!addRule(`Avoid ${name}. Reason: ${reason}`)) return;
      notify('Rule saved for future workouts.');
    } else {
      const remaining = state.nextWorkoutFeedback.filter(note => exerciseKey(note.exercise) !== exerciseKey(name));
      if (remaining.length >= Training.feedbackLimit) throw new Error('Remove a pending note in Profile & Rules before adding another.');
      if (!commit({ ...state, nextWorkoutFeedback: [...remaining, { exercise: name, reason }] })) return;
      notify('Note saved for your next AI workout.');
    }
    dialog.close();
  } catch (error) {
    feedback.textContent = error.message;
  }
}

function exportBackup() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `iron-ai-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importBackup(file) {
  if (!file || busy) return;
  let next;
  try { next = Training.readState(JSON.parse(await file.text())); }
  catch (error) { notify(`Import failed: ${error.message}`); return; }
  if (busy || !confirm('Replace the local profile, rules, current workout, settings, and history with this backup?')) return;
  if (commit(next)) {
    finishResult = '';
    navigate();
    notify('Backup imported.');
  }
}

document.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const card = button.closest('[data-exercise]');
  const action = button.dataset.action;
  switch (action) {
    case 'generate': generate(); break;
    case 'finish': finishWorkout(); break;
    case 'swap': openSwap(card); break;
    case 'choose-swap': chooseSwap(Number(button.dataset.index)); break;
    case 'close-dialog': if (!busy) dialog.close(); break;
    case 'add-set':
      if (changeExercise(card.dataset.exercise, exercise => ({
        ...exercise, actual: [...exercise.actual, Training.makeSet(exercise.plan)]
      }))) renderWorkout();
      break;
    case 'remove-set': {
      const index = Number(button.closest('[data-set]').dataset.set);
      const exercise = state.draft.exercises.find(item => item.id === card.dataset.exercise);
      if (exercise.actual[index].done && !confirm('Remove this completed set?')) break;
      if (changeExercise(exercise.id, item => ({ ...item, actual: item.actual.filter((_, setIndex) => setIndex !== index) }))) renderWorkout();
      break;
    }
    case 'remove-rule':
      if (commit({ ...state, rules: state.rules.filter((_, index) => index !== Number(button.dataset.index)) })) renderProfile();
      break;
    case 'remove-feedback':
      if (!busy && commit({ ...state, nextWorkoutFeedback: state.nextWorkoutFeedback.filter((_, index) => index !== Number(button.dataset.index)) })) renderQueuedFeedback();
      break;
    case 'show-key':
      keyVisible = !keyVisible;
      byId('api-key').type = keyVisible ? 'text' : 'password';
      button.textContent = keyVisible ? 'Hide' : 'Show';
      break;
    case 'export': exportBackup(); break;
    case 'import': byId('import-file').click(); break;
    case 'install':
      if (installPrompt) {
        installPrompt.prompt().finally(() => {
          installPrompt = null;
          if (activeTab === 'settings') renderSettings();
        });
      }
      break;
    default: break;
  }
});

document.addEventListener('change', event => {
  const control = event.target;
  if (control.hasAttribute('data-workout-count')) {
    const exerciseCount = Number(control.value);
    if (!busy && workoutCounts.includes(exerciseCount)) commit({ ...state, exerciseCount });
    document.querySelectorAll('[data-workout-count]').forEach(select => { select.value = state.exerciseCount; });
    return;
  }
  if (control.dataset.field) {
    const card = control.closest('[data-exercise]');
    const row = control.closest('[data-set]');
    const field = control.dataset.field;
    const index = Number(row.dataset.set);
    const previous = state.draft?.exercises.find(item => item.id === card.dataset.exercise)?.actual[index];
    if (!previous) return;
    const value = field === 'done' ? control.checked : Number(control.value);
    if (changeExercise(card.dataset.exercise, exercise => ({
      ...exercise, actual: exercise.actual.map((set, item) => item === index ? { ...set, [field]: value } : set)
    }))) {
      if (field === 'done') row.classList.toggle('done', value);
      renderProgress();
    } else if (field === 'done') control.checked = previous.done;
    else control.value = previous[field];
  }
  if (control.id === 'quick-split' || control.id === 'quick-split-day' || control.id === 'quick-variety') {
    const split = control.id === 'quick-split' ? control.value : state.profile.split;
    const splitDays = Training.splitDays(split);
    const selectedDay = control.id === 'quick-split-day' ? control.value : splitDays[0];
    const profile = { ...state.profile,
      split,
      splitIndex: control.id === 'quick-split-day' ? Math.max(0, splitDays.indexOf(selectedDay)) :
        control.id === 'quick-split' && split !== state.profile.split ? 0 : state.profile.splitIndex,
      varietyMode: control.id === 'quick-variety' ? control.value : state.profile.varietyMode
    };
    if (commit({ ...state, profile })) renderWorkout();
  }
  if (control.id === 'chart-exercise') { selectedExercise = control.value; renderChart(); }
  if (control.id === 'chart-metric') { metric = control.value; renderChart(); }
  if (control.id === 'import-file') {
    importBackup(control.files[0]);
    control.value = '';
  }
});

document.addEventListener('input', event => {
  if (event.target.id === 'workout-notes' && state.draft) {
    commit({ ...state, draft: { ...state.draft, notes: event.target.value } });
  }
});

document.addEventListener('submit', event => {
  const form = event.target;
  event.preventDefault();
  const values = new FormData(form);
  if (form.id === 'profile-form') {
    const profile = {
      level: values.get('level'), goal: values.get('goal'), days: Number(values.get('days')),
      equipment: values.getAll('equipment'),
      split: values.get('split'), splitIndex: values.get('split') === state.profile.split ? state.profile.splitIndex : 0,
      varietyMode: values.get('varietyMode')
    };
    if (!profile.equipment.length) { notify('Select your available equipment. Bodyweight works without gear.'); return; }
    if (commit({ ...state, profile })) notify('Training preferences saved.');
  }
  if (form.id === 'rule-form') {
    const rule = byId('rule-input').value.trim();
    if (!rule) { notify('Enter a rule or substitution.'); return; }
    try {
      if (addRule(rule)) {
        renderProfile();
        byId('rule-input').focus();
        notify('Rule saved.');
      }
    } catch (error) { notify(error.message); }
  }
  if (form.id === 'developer-test-form') {
    const lift = String(values.get('lift') ?? '').trim();
    const test = {
      enabled: values.has('enabled'), lift,
      weight: Number(values.get('weight')), sets: Number(values.get('sets')),
      reps: Number(values.get('reps')), completedSets: Number(values.get('completedSets')),
      lastCompletedReps: Number(values.get('lastCompletedReps'))
    };
    if (!lift || lift.length > 90 || !Number.isFinite(test.weight) || test.weight < 0 || test.weight > 2000 ||
        !Number.isInteger(test.sets) || test.sets < 1 || test.sets > Training.maxSets ||
        !Number.isInteger(test.reps) || test.reps < 1 || test.reps > Training.maxReps ||
        !Number.isInteger(test.completedSets) || test.completedSets < 1 || test.completedSets > test.sets ||
        !Number.isInteger(test.lastCompletedReps) || test.lastCompletedReps < 1 || test.lastCompletedReps > test.reps) {
      notify('Check the simulated lift values and keep them within the displayed ranges.');
      return;
    }
    developerTest = test;
    renderSettings();
    notify(test.enabled ? 'Developer test scenario enabled for workout generation.' : 'Developer test scenario saved but disabled.');
  }
  if (form.id === 'settings-form') {
    const key = values.get('key').trim();
    const settings = { demo: values.has('demo'), model: values.get('model'), increment: Number(values.get('increment')) };
    try {
      if (key) localStorage.setItem(apiKeyName, key);
      else localStorage.removeItem(apiKeyName);
    } catch {
      notify('The API key could not be saved in browser storage.');
      return;
    }
    if (commit({ ...state, settings })) {
      renderMode();
      keyVisible = false;
      renderSettings();
      notify('Settings saved.');
    }
  }
});

byId('swap-form').addEventListener('submit', event => {
  event.stopPropagation();
  submitSwap(event);
});
dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
byId('mode-indicator').addEventListener('click', () => { location.hash = 'settings'; });
window.addEventListener('hashchange', navigate);
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  if (activeTab === 'settings') renderSettings();
});

navigate();
if (storageError) notify(storageError);
// The same pinned Chart.js release is in the PWA shell for offline and CDN failures.
if (!window.Chart) {
  const fallbackChart = document.createElement('script');
  fallbackChart.src = './assets/vendor/chart.umd.min.js';
  fallbackChart.addEventListener('load', () => {
    window.dispatchEvent(new Event('iron-chart-ready'));
    if (activeTab === 'history' && byId('progress-chart')) renderChart();
  });
  document.head.append(fallbackChart);
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Offline setup could not start:', error));
}


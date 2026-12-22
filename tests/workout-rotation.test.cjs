const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const source = readFileSync(join(__dirname, '..', 'workouts.js'), 'utf8');
const training = (fetch) => runInNewContext(source + '\nTraining', { crypto: { randomUUID }, AbortSignal, fetch });
const anchors = ['Dumbbell Bench Press', 'Lat Pulldown', 'Dumbbell Curl', 'Dumbbell Squat'];
const recentAccessories = [
  'Dumbbell Romanian Deadlift', 'Dumbbell Lateral Raise', 'Dumbbell Reverse Lunge',
  'Dumbbell Triceps Extension', 'Dead Bug', 'Chest-Supported Dumbbell Row',
  'Incline Machine Chest Press', 'Leg Press', 'Dumbbell Front Raise', 'Reverse Crunch'
];

function plan(name) {
  return { name, sets: 2, reps: 8, weight: 20, rationale: 'Use controlled reps.' };
}

function loggedWorkout(day, names) {
  return {
    id: randomUUID(), title: 'Full Body', duration: 45, notes: 'Private session comments',
    date: `2026-12-${day}T12:00:00.000Z`,
    exercises: names.map(name => ({
      id: randomUUID(), plan: plan(name), actual: [{ done: true, weight: 20, reps: 8 }, { done: true, weight: 20, reps: 8 }]
    }))
  };
}

function profile(engine) {
  const state = engine.defaultState();
  state.profile.equipment = [...engine.equipment, 'Barbell', 'Rack', 'Kettlebells', 'Bands', 'Pull-up bar'];
  state.rules = ['Progression lifts: DB Bench Press, Lat Pulldown Machine, Dumbbell Curls, Dumbbell Squats'];
  state.history = [
    loggedWorkout('19', [anchors[0], anchors[1], anchors[2], 'Dumbbell RDL', ...recentAccessories.slice(1, 5)]),
    loggedWorkout('17', [anchors[0], anchors[1], anchors[3], 'Dumbbell Chest-Supported Row', ...recentAccessories.slice(6)]),
    loggedWorkout('15', [anchors[2], anchors[3], 'Leg Extension'])
  ];
  return state;
}

function modelResponse(names) {
  return {
    ok: true,
    async json() {
      return { choices: [{
        finish_reason: 'stop',
        message: { content: JSON.stringify({ title: 'Full Body', exercises: names.map(plan) }) }
      }] };
    }
  };
}

const namesOf = workout => Array.from(workout.exercises, exercise => exercise.plan.name);

test('Full Body keeps two or three rotating anchors and four or five fresh accessories', () => {
  const engine = training();
  const state = profile(engine);
  const workout = engine.demoWorkout(state);
  const names = namesOf(workout);
  assert.equal(names.length, 8);
  assert.equal(names.filter(name => anchors.includes(name)).length, 3);
  assert.ok(names.includes('Dumbbell Squat'), 'prioritize the least recently performed anchor');
  assert.ok(names.every(name => !recentAccessories.includes(name)), 'exclude accessories and aliases from both prior workouts');

  const restedAnchor = anchors.find(name => !names.includes(name));
  state.history.unshift(loggedWorkout('20', names));
  assert.ok(namesOf(engine.demoWorkout(state)).includes(restedAnchor));

  for (const [exerciseCount, coreCount, accessoryCount] of [[6, 2, 4], [7, 3, 4], [8, 3, 5]]) {
    const updated = profile(engine);
    updated.exerciseCount = exerciseCount;
    const longerOrShorter = namesOf(engine.demoWorkout(updated));
    assert.equal(longerOrShorter.filter(name => anchors.includes(name)).length, coreCount);
    assert.equal(longerOrShorter.filter(name => !anchors.includes(name)).length, accessoryCount);
  }
  const twoAnchors = engine.defaultState();
  const named = ['Dumbbell Bench Press', 'Goblet Squat'];
  twoAnchors.rules = [`Progression lifts: ${named.join(', ')}`];
  const twoAnchorsWorkout = namesOf(engine.demoWorkout(twoAnchors));
  assert.equal(twoAnchorsWorkout.length, 8);
  assert.equal(twoAnchorsWorkout.filter(name => named.includes(name)).length, 2);
});

test('the workout picker defaults to eight and takes precedence over legacy count and time rules', () => {
  const engine = training();
  const state = profile(engine);
  delete state.exerciseCount;
  state.profile.minutes = 20;
  state.rules.push('Exercise count: 3');
  const migrated = engine.readState(state);
  const workout = engine.demoWorkout(migrated);
  const names = namesOf(workout);
  assert.equal(migrated.exerciseCount, 8);
  assert.equal('minutes' in migrated.profile, false);
  assert.equal(migrated.history[0].duration, 45);
  assert.equal('duration' in workout, false);
  assert.equal(workout.source, 'demo');
  assert.equal(names.length, 8);
  assert.equal(names.filter(name => anchors.includes(name)).length, 3);
  assert.ok(names.every(name => !recentAccessories.includes(name)));
  assert.ok(names.every(name => engine.swapAlternatives(migrated, name, names).length > 0));

  const withoutAnchors = engine.defaultState();
  assert.equal(namesOf(engine.demoWorkout(withoutAnchors)).length, 8);
  for (const exerciseCount of [1, 3, 5]) {
    migrated.exerciseCount = exerciseCount;
    migrated.draft = engine.demoWorkout(migrated);
    const saved = engine.readState(JSON.parse(JSON.stringify(migrated)));
    assert.equal(saved.exerciseCount, exerciseCount);
    assert.equal(saved.draft.exercises.length, exerciseCount);
    assert.equal(saved.draft.source, 'demo');
  }
});

test('invalid JSON and a three-exercise AI plan recover with all eight saved exercises', async () => {
  const requests = [];
  const engine = training(async (_url, request) => {
    const { messages } = JSON.parse(request.body);
    const context = JSON.parse(messages[1].content);
    requests.push(context);
    if (requests.length === 1) {
      return {
        ok: true,
        async json() {
          return { choices: [{ finish_reason: 'stop', message: { content: '{"title":' } }] };
        }
      };
    }
    const proposed = [...context.exercise_pool.core, ...context.suggested_accessories];
    return modelResponse(requests.length === 2 ? proposed.slice(0, 3) : proposed);
  });
  const state = profile(engine);
  const recovered = await engine.requestAI(state, 'test-key');
  assert.equal(recovered.source, 'local-fallback');
  assert.equal(recovered.exercises.length, 8);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].target_exercise_count, 8);
  assert.equal(requests[0].target_core_count, 3);
  assert.equal(requests[0].target_accessory_count, 5);
  assert.match(requests[1].previous_selection_issue, /valid workout JSON/);

  const next = await engine.requestAI(state, 'test-key');
  assert.equal(next.source, 'ai');
  assert.equal(next.exercises.length, 8);
  assert.equal(requests.length, 3);
});

test('an explicit count reports a constraint conflict instead of saving a shorter workout', async () => {
  const engine = training(() => assert.fail('an infeasible count should not call OpenAI'));
  const state = engine.defaultState();
  state.profile = { ...state.profile, equipment: ['Machines'], split: 'Upper/Lower', splitIndex: 1 };
  assert.throws(() => engine.demoWorkout(state), /selected 8-exercise.*too few eligible options/);
  await assert.rejects(engine.requestAI(state, 'test-key'), /selected 8-exercise.*too few eligible options/);
});

test('AI receives compact anchor history and retries a workout that repeats an accessory', async () => {
  const requests = [];
  const engine = training(async (_url, request) => {
    const body = JSON.parse(request.body);
    const context = JSON.parse(body.messages[1].content);
    requests.push({ context, instructions: body.messages[0].content });
    if (requests.length === 1) {
      const repeated = [...valid];
      repeated[repeated.length - 1] = 'Dumbbell RDL';
      return modelResponse(repeated);
    }
    return modelResponse(valid);
  });
  const state = profile(engine);
  const valid = namesOf(engine.demoWorkout(state));
  const result = await engine.requestAI(state, 'test-key');
  assert.equal(result.source, 'ai');
  assert.deepEqual(namesOf(result), valid);
  assert.equal(requests.length, 2);
  const { context, instructions } = requests[0];
  assert.deepEqual(Object.keys(context.core_lift_history), anchors);
  assert.deepEqual(context.core_lift_history['Dumbbell Squat'], [
    { date: '2026-12-17', topWeight: 20, reps: 8, hit: true },
    { date: '2026-12-15', topWeight: 20, reps: 8, hit: true }
  ]);
  assert.deepEqual(context.last_workout_accessories_to_avoid, recentAccessories);
  assert.equal(context.target_core_count, 3);
  assert.equal(context.target_accessory_count, 5);
  assert.equal(context.exercise_pool.core.length, 3);
  assert.deepEqual([...context.exercise_pool.core, ...context.suggested_accessories], valid);
  assert.ok(Object.values(context.exercise_pool.accessories).flat().every(name => !recentAccessories.includes(name) && !anchors.includes(name)));
  assert.ok(!JSON.stringify(context).includes('Private session comments'));
  assert.equal('recent' in context, false);
  assert.equal('minutes' in context.profile, false);
  assert.doesNotMatch(instructions, /session length|duration/);
  assert.match(instructions, /per dumbbell/);
  assert.match(requests[1].context.previous_selection_issue, /approved, fresh accessory names/);
});

test('two off-list AI plans recover with the validated local selection and preserve queued notes', async () => {
  let requests = 0;
  const engine = training(async (_url, request) => {
    requests += 1;
    const body = JSON.parse(request.body);
    const context = JSON.parse(body.messages[1].content);
    const listed = [...context.exercise_pool.core, ...Object.values(context.exercise_pool.accessories).flat()];
    assert.ok(['Machine Shoulder Press', 'Cable Seated Row', 'Barbell Bench Press'].every(name => !listed.includes(name)));
    return modelResponse([...names.slice(0, -1), 'Machine Shoulder Press']);
  });
  const state = profile(engine);
  const queued = { exercise: 'Dumbbell Curl', reason: 'Prefer a supported arm position.' };
  state.nextWorkoutFeedback.push(queued);
  state.rules.push('Progression lifts: Cable Seated Row, Barbell Bench Press');
  const workout = engine.demoWorkout(state);
  const names = namesOf(workout);
  for (const name of names) {
    const swaps = engine.swapAlternatives(state, name, names);
    assert.ok(swaps.length, name);
    assert.ok(swaps.every(({ entry }) => !/barbell|kettlebell|band|pull-up|cable.*(?:row|press)/i.test(entry.name) || entry.name === 'Cable Pallof Press'));
  }
  const rows = engine.swapAlternatives(state, 'Cable Seated Row', ['Cable Seated Row']);
  assert.ok(rows.some(({ entry }) => entry.name === 'Chest-Supported Machine Row'));
  assert.ok(rows.every(({ entry }) => /row|pulldown/i.test(entry.name) && !/cable|barbell|band/i.test(entry.name)));
  const biceps = engine.swapAlternatives(state, 'Dumbbell Curl', ['Dumbbell Curl']);
  assert.ok(biceps.some(({ entry }) => entry.name === 'Cable Curl'));
  assert.ok(biceps.findIndex(({ entry }) => entry.name === 'Cable Curl') > biceps.findIndex(({ entry }) => entry.name === 'Dumbbell Hammer Curl'));
  const recovered = await engine.requestAI(state, 'test-key');
  assert.equal(requests, 2);
  assert.equal(recovered.source, 'local-fallback');
  assert.deepEqual(namesOf(recovered), names);
  assert.equal(state.nextWorkoutFeedback[0], queued);
});

test('OpenAI errors and explicit constraint conflicts keep their messages', async () => {
  const rateLimited = training(async () => ({ ok: false, status: 429 }));
  await assert.rejects(rateLimited.requestAI(profile(rateLimited), 'test-key'), /rate or quota limit/);

  const unavailable = training(async () => ({
    ok: true,
    async json() {
      return { choices: [{ finish_reason: 'stop', message: { content: '{"unavailable":true}' } }] };
    }
  }));
  await assert.rejects(unavailable.requestAI(profile(unavailable), 'test-key'), /No suitable plan matched/);
});

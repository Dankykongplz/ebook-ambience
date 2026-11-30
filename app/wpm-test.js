// "Learn your reading speed": a short timed reading test.
//
// The reader reads one passage at their normal pace, presses Done, and
// answers one easy question (so a skim is easy to spot). Words / minutes is
// their speed. Sound cues use that speed to guess when the reader reaches the
// line a sound is pinned to, so a good number makes effects land on time.
//
// Passages are original text written for this test, so there is no licensing
// to worry about. Each round uses a passage not used yet; two or more rounds
// are averaged.

const PASSAGES = [
  {
    title: 'The lighthouse keeper',
    text: `Every evening at six, Marta climbed the hundred and twelve steps of the lighthouse with a tin of oil in one hand and a rag in the other. The lamp no longer needed oil, since the harbour board had sent men to fit it with an electric bulb ten years before, but she oiled the brass fittings anyway because her father had done it and his mother before him. The steps were narrow and turned to the left, and on windy nights the whole tower hummed like a bottle someone was blowing across.

At the top she wiped the salt from the glass and looked out over the water. Most nights there was nothing to see but the slow sweep of the beam and the lights of the fishing boats coming home. Once, years ago, she had seen a whale surface in the path of the light, huge and grey and shining, and then slide under again without a sound. She had told no one, partly because nobody would believe her and partly because she liked having it to herself.

When the boats were in, she wrote the time in the log, drank a cup of tea that was always too strong, and went back down the hundred and twelve steps. The wind followed her all the way to the bottom.`,
    question: 'What did Marta once see from the top of the lighthouse?',
    choices: ['A shipwreck', 'A whale', 'A storm over the town'],
    answer: 1,
  },
  {
    title: 'The night train',
    text: `The train left the city a little after midnight, and for the first hour Jonah watched the lights of the suburbs thin out until there was only darkness and his own face in the window. The carriage was almost empty. An old man across the aisle slept with his hat over his eyes, and somewhere near the back a baby fussed and was quietly hushed. The wheels kept a steady rhythm on the rails, two quick beats and a pause, over and over.

He had packed in a hurry. He had his coat, a paper bag of oranges, and a letter from his sister that he had already read four times. She had written that the farm needed help with the harvest and that their mother was not as strong as she pretended to be. She had not written that she was frightened, but he could hear it in the short sentences.

Around three in the morning the train slowed for a station with no name on its sign. A single lamp swung over the platform. Nobody got on and nobody got off, and after a minute the whistle blew and the town slid away behind them. Jonah peeled an orange, ate it slowly, and finally slept until the sun came up over the fields.`,
    question: 'What did Jonah bring to eat?',
    choices: ['Sandwiches', 'Oranges', 'Bread and cheese'],
    answer: 1,
  },
  {
    title: 'The market in the rain',
    text: `By the time the rain started, the market was already half packed away. The fruit sellers pulled tarps over their crates, the flower woman carried her buckets under the bridge, and the boy who sold newspapers simply stuffed the last few under his jumper and ran. Only the man with the soup stall stayed where he was. His awning was old and patched, but it was wide, and soon a dozen people were crowded beneath it holding paper cups and pretending they had planned to stop anyway.

The soup was lentil, the same as every Thursday. Nobody ever asked what was in it. It was thick and hot and tasted faintly of smoke, and the man ladled it out without hurrying, nodding at people he knew and asking strangers where they were from. Rain drummed on the canvas above them and ran off the edges in silver strings.

A small dog trotted in out of the wet and sat by the man's boots as if it had an appointment. He gave it the end of a bread roll. When the rain finally eased, the crowd drifted off in ones and twos, and the stalls came back out, steaming a little in the thin afternoon sun.`,
    question: 'Which stall stayed open in the rain?',
    choices: ['The flower stall', 'The soup stall', 'The newspaper stand'],
    answer: 1,
  },
];

export const wordCount = (s) => (s.match(/[A-Za-z0-9À-ɏ'’-]+/g) || []).length;
const clamp = (w) => Math.round(Math.min(600, Math.max(100, w)));

// Words per minute for one round. Exported for tests.
export function roundWpm(words, ms) { return words / (ms / 60000); }

export function setupWpmTest({ pace, store, onApply }) {
  const dlg = document.getElementById('wpmTest');
  const q = (sel) => dlg.querySelector(sel);
  let next = store.get('wpmTestNext', 0) % PASSAGES.length;
  let rounds = [];      // { wpm, correct }
  let current = null;   // { passage, words, startedAt }

  const show = (step) => {
    for (const el of dlg.querySelectorAll('[data-step]')) el.hidden = el.dataset.step !== step;
    dlg.dataset.step = step;
  };

  function open() {
    rounds = [];
    q('#wpmTestCurrent').textContent = `${pace.wpm} wpm`;
    show('intro');
    if (!dlg.open) dlg.showModal();
  }

  function startRound() {
    const passage = PASSAGES[next];
    next = (next + 1) % PASSAGES.length;
    store.set('wpmTestNext', next);
    current = { passage, words: wordCount(passage.text) };
    q('#wpmTestTitle').textContent = passage.title;
    q('#wpmTestText').innerHTML = passage.text.split(/\n\s*\n/).map((p) => `<p>${p}</p>`).join('');
    show('read');
    q('#wpmTestText').scrollTop = 0;
    q('#wpmTestDone').focus();
    current.startedAt = performance.now();
  }

  function finishReading() {
    const ms = performance.now() - current.startedAt;
    current.wpm = roundWpm(current.words, ms);
    current.seconds = ms / 1000;
    const { passage } = current;
    q('#wpmTestQuestion').textContent = passage.question;
    q('#wpmTestChoices').innerHTML = passage.choices
      .map((c, i) => `<button type="button" data-choice="${i}">${c}</button>`).join('');
    show('question');
  }

  function answer(i) {
    const correct = i === current.passage.answer;
    const tooFast = current.wpm > 1000; // pressed Done without really reading
    rounds.push({ wpm: current.wpm, correct, tooFast, counts: correct && !tooFast, seconds: current.seconds, words: current.words });
    showResult();
  }

  function result() {
    const good = rounds.filter((r) => r.counts);
    const use = good.length ? good : rounds; // ignore missed rounds once there is a good one
    return clamp(use.reduce((a, r) => a + r.wpm, 0) / use.length);
  }

  function showResult() {
    const last = rounds[rounds.length - 1];
    const wpm = result();
    q('#wpmTestResult').textContent = `${wpm} wpm`;
    const lines = rounds.map((r, i) =>
      `Round ${i + 1}: ${r.words} words in ${Math.round(r.seconds)} s = ${Math.round(r.wpm)} wpm${r.counts ? '' : r.correct ? ' (too fast, not counted)' : ' (question missed, not counted)'}`);
    if (rounds.length > 1) lines.push(`Your speed is the average of the rounds that count.`);
    q('#wpmTestRounds').innerHTML = lines.map((l) => `<li>${l}</li>`).join('');
    let note = '';
    if (last.tooFast) note = 'That was too quick to be reading, so it does not count. Try another round at your normal pace.';
    else if (!last.correct) note = 'You missed the question, so you may have skimmed. Try another round at your normal pace.';
    else if (last.wpm > 600) note = 'That was very fast. Speeds are capped at 600 wpm.';
    else if (last.wpm < 100) note = 'That was slow for this test. Speeds start at 100 wpm.';
    q('#wpmTestNote').textContent = note;
    q('#wpmTestNote').hidden = !note;
    q('#wpmTestUse').textContent = `Use ${wpm} wpm`;
    q('#wpmTestUse').disabled = !rounds.some((r) => r.counts);
    q('#wpmTestAgain').textContent = rounds.length < PASSAGES.length ? 'Read another passage' : 'Start over';
    q('#wpmTestKeepLearning').checked = !pace.fixed;
    show('result');
  }

  function apply() {
    const wpm = result();
    pace.wpm = wpm;
    pace.fixed = !q('#wpmTestKeepLearning').checked;
    store.set('wpm', wpm);
    store.set('wpmFixed', pace.fixed);
    store.set('wpmTested', { wpm, at: new Date().toISOString(), rounds: rounds.length });
    onApply?.(wpm);
    dlg.close();
  }

  dlg.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (e.target === dlg) { dlg.close(); return; } // click on the backdrop
    if (!t) return;
    if (t.dataset.choice !== undefined) answer(+t.dataset.choice);
    else if (t.id === 'wpmTestStart') startRound();
    else if (t.id === 'wpmTestDone') finishReading();
    else if (t.id === 'wpmTestAgain') { if (rounds.length >= PASSAGES.length) rounds = []; startRound(); }
    else if (t.id === 'wpmTestUse') apply();
    else if (t.dataset.close !== undefined) dlg.close();
  });

  return { open, passages: PASSAGES };
}

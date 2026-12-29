import test from 'node:test';
import assert from 'node:assert/strict';
import { FormationPresentation } from '../src/screens/formation-presentation.js';

test('formation advances only on bounded, fully visible frames', () => {
  const clock = new FormationPresentation(.5);
  clock.tick({ now: 0, visible: true });
  clock.tick({ now: 100, visible: true });
  clock.tick({ now: 200, visible: false });
  clock.tick({ now: 10000, visible: true });
  assert.equal(clock.elapsed, .1);
  clock.tick({ now: 10100, visible: true });
  assert.equal(clock.elapsed, .2);
  clock.tick({ now: 12000, visible: true });
  assert.equal(clock.elapsed, .2);
  assert.equal(clock.done, false);
  for (const now of [12100, 12200, 12300]) clock.tick({ now, visible: true });
  assert.equal(clock.done, true);
  assert.equal(clock.elapsed, .5);
});

test('pause and backwards timestamps never advance a formation', () => {
  const clock = new FormationPresentation(1);
  clock.tick({ now: 500, visible: true });
  clock.tick({ now: 400, visible: true });
  assert.equal(clock.elapsed, 0);
  clock.tick({ now: 500, visible: true });
  clock.interrupt();
  clock.tick({ now: 30000, visible: true });
  assert.equal(clock.elapsed, .1);
  clock.tick({ now: Infinity, visible: true });
  clock.tick({ now: 31000, visible: true });
  assert.equal(clock.elapsed, .1);
});

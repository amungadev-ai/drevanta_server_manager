import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRun, parseCron, describeCron } from '../cron.mjs';

test('cron expressions parse, schedule and describe truthfully in UTC', () => {
  assert.ok(parseCron('*/15 * * * *'), 'step expressions parse');
  assert.ok(parseCron('0 2 1,15 * 1'), 'lists and restricted days parse');
  assert.equal(parseCron('61 * * * *'), null, 'out-of-range minutes are rejected');
  assert.equal(parseCron('0 2 * *'), null, 'four fields are rejected');
  assert.equal(parseCron('*/0 * * * *'), null, 'zero steps are rejected');
  assert.equal(parseCron('0 25 * * *'), null, 'out-of-range hours are rejected');
  assert.equal(nextRun('5 3 * * *', new Date('2026-12-04T10:00:00Z')), '2026-12-05T03:05:00.000Z');
  assert.equal(nextRun('5 3 * * *', new Date('2026-12-05T03:00:00Z')), '2026-12-05T03:05:00.000Z');
  assert.equal(nextRun('* * * * *', new Date('2026-12-04T10:00:30Z')), '2026-12-04T10:01:00.000Z');
  assert.equal(nextRun('30 12 * * 1', new Date('2026-12-04T10:00:00Z')), '2026-12-07T12:30:00.000Z', 'weekly schedules land on Monday');
  assert.equal(nextRun('0 2 31 2 *', new Date('2026-12-04T10:00:00Z')), null, 'impossible dates return null instead of looping forever');
  assert.equal(nextRun('junk', new Date()), null);
  assert.equal(describeCron('* * * * *'), 'Every minute');
  assert.equal(describeCron('30 * * * *'), 'Hourly at :30');
  assert.equal(describeCron('30 2 * * *'), 'Daily at 02:30');
  assert.equal(describeCron('30 2 * * 1'), 'Weekly on Monday at 02:30');
  assert.equal(describeCron('0 3 5 * *'), 'Monthly on day 5 at 03:00');
  assert.equal(describeCron('*/7 4 * * *'), 'Custom schedule');
});

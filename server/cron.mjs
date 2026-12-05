/* Application cron jobs: five-field UTC schedules executed inside the
 * application's active container, with run history and manual runs. */
import { Problem, ensure } from './security.mjs';

const BOUNDS = { minute: [0, 59], hour: [0, 23], day: [1, 31], month: [1, 12], weekday: [0, 6] };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parseField(value, kind) {
  const [low, high] = BOUNDS[kind];
  const result = new Set();
  for (const part of String(value || '').trim().split(',')) {
    if (!part) return null;
    const [range, step] = part.split('/');
    const interval = step === undefined ? 1 : Number(step);
    if (!Number.isInteger(interval) || interval < 1 || (step !== undefined && range !== '*' && range !== String(low))) return null;
    let start = low, end = high;
    if (range !== '*' && range !== '?') {
      const pair = range.split('-');
      start = Number(pair[0]); end = pair[1] === undefined ? start : Number(pair[1]);
      if (kind === 'weekday' && start === 7) start = 0;
      if (kind === 'weekday' && end === 7) end = 0;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < low || end > high || start > end) return null;
    }
    for (let value = start; value <= end; value += interval) result.add(value);
  }
  return result.size ? result : null;
}

export function parseCron(expression) {
  const parts = String(expression || '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const fields = {};
  for (const [index, kind] of [['0', 'minute'], ['1', 'hour'], ['2', 'day'], ['3', 'month'], ['4', 'weekday']]) {
    const parsed = parseField(parts[Number(index)], kind);
    if (!parsed) return null;
    fields[kind] = parsed;
  }
  return fields;
}

/* Classic Vixie behavior: when both day-of-month and weekday are restricted,
 * either one matches. */
export function nextRun(expression, from = new Date()) {
  const fields = parseCron(expression); if (!fields) return null;
  const parts = String(expression).trim().split(/\s+/), dayRestricted = parts[2] !== '*', weekRestricted = parts[4] !== '*';
  const cursor = new Date(from.getTime());
  cursor.setUTCSeconds(0, 0); cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  const limit = 366 * 24 * 60;
  for (let step = 0; step < limit; step++) {
    if (!fields.month.has(cursor.getUTCMonth() + 1)) { cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1); cursor.setUTCHours(0, 0, 0, 0); continue; }
    const domOk = fields.day.has(cursor.getUTCDate()), weekOk = fields.weekday.has(cursor.getUTCDay());
    const dayOk = dayRestricted && weekRestricted ? domOk || weekOk : dayRestricted ? domOk : weekOk;
    if (!dayOk) { cursor.setUTCDate(cursor.getUTCDate() + 1); cursor.setUTCHours(0, 0, 0, 0); continue; }
    if (!fields.hour.has(cursor.getUTCHours())) { cursor.setUTCHours(cursor.getUTCHours() + 1, 0, 0, 0); continue; }
    if (!fields.minute.has(cursor.getUTCMinutes())) { cursor.setUTCMinutes(cursor.getUTCMinutes() + 1, 0, 0); continue; }
    return cursor.toISOString();
  }
  return null;
}

export function describeCron(expression) {
  const fields = parseCron(expression); if (!fields) return 'Invalid schedule';
  const parts = String(expression).trim().split(/\s+/);
  if (fields.minute.size === 60 && fields.hour.size === 24) return 'Every minute';
  if (fields.minute.size === 1 && fields.hour.size === 24) return `Hourly at :${String([...fields.minute][0]).padStart(2, '0')}`;
  if (fields.minute.size === 1 && fields.hour.size === 1) {
    const time = `${String([...fields.hour][0]).padStart(2, '0')}:${String([...fields.minute][0]).padStart(2, '0')}`;
    if (fields.day.size === 1 && parts[4] === '*') return `Monthly on day ${[...fields.day][0]} at ${time}`;
    if (fields.weekday.size === 1 && parts[2] === '*') return `Weekly on ${WEEKDAYS[[...fields.weekday][0]]} at ${time}`;
    return `Daily at ${time}`;
  }
  return 'Custom schedule';
}

export class CronJobs {
  constructor(plane) { this.plane = plane; }
  safe(job) {
    const app = job.applicationId ? this.plane.store.get('application', job.applicationId) : null;
    return { id: job.id, name: job.name, applicationId: job.applicationId || null, app: app?.name || null, project: job.projectId, command: job.command, schedule: job.schedule, label: describeCron(job.schedule), enabled: !!job.enabled, lastRunAt: job.lastRunAt || null, lastState: job.lastState || null, lastDurationMs: job.lastDurationMs ?? null, lastExitCode: job.lastExitCode ?? null, nextRunAt: job.enabled ? (job.nextRunAt || nextRun(job.schedule)) : null, createdAt: job.createdAt };
  }
  tick() {
    let queued = 0;
    for (const job of this.plane.store.list('cronJob').filter(item => item.enabled)) {
      const next = nextRun(job.schedule); if (!next) { this.plane.store.put('cronJob', { ...job, enabled: false, lastState: 'invalid' }); continue; }
      if (!job.nextRunAt) { this.plane.store.put('cronJob', { ...job, nextRunAt: next }); continue; }
      if (Date.now() < Date.parse(job.nextRunAt)) continue;
      const following = nextRun(job.schedule, new Date(Date.parse(job.nextRunAt) + 60000)) || next;
      if (this.plane.store.list('operation').some(item => item.type === 'cron.run' && item.resourceId === job.applicationId && item.state === 'queued')) { this.plane.store.put('cronJob', { ...this.plane.store.get('cronJob', job.id), nextRunAt: following }); continue; }
      const app = this.plane.store.get('application', job.applicationId);
      if (!app || app.observedState !== 'running') { this.plane.store.put('cronJob', { ...this.plane.store.get('cronJob', job.id), nextRunAt: following, lastState: app ? 'app_stopped' : 'unassigned' }); continue; }
      this.plane.enqueue({ id: 'system' }, 'cron.run', app, { cronJobId: job.id, scheduledAt: job.nextRunAt, source: 'schedule' }, `cron:${job.id}:${job.nextRunAt}`, null);
      this.plane.store.put('cronJob', { ...this.plane.store.get('cronJob', job.id), nextRunAt: following });
      queued++;
    }
    return queued;
  }
}

export async function runCronJob(plane, context) {
  const { job, store, signal, log } = context;
  const cronJob = store.get('cronJob', job.input.cronJobId); ensure(cronJob, 'This scheduled job was removed.', 404);
  const app = store.get('application', cronJob.applicationId); ensure(app, 'Assign an application before running this job.', 409);
  const release = store.get('release', app.activeReleaseId); ensure(release?.container, 'The application has no active deployment to run commands in.', 409);
  ensure(plane.driver?.execInContainer, 'The VPS execution adapter is not enabled.', 503, 'host_not_configured');
  ensure(typeof cronJob.command === 'string' && cronJob.command.length <= 2000, 'The scheduled command is invalid.');
  const started = Date.now();
  log(`Running "${cronJob.command}" in ${release.container}.`);
  const observed = await plane.driver.execInContainer({ ...context, container: release.container, command: cronJob.command });
  const durationMs = Date.now() - started;
  store.put('cronJob', { ...store.get('cronJob', cronJob.id), lastRunAt: new Date(started).toISOString(), lastState: observed.exitCode === 0 ? 'succeeded' : 'failed', lastDurationMs: durationMs, lastExitCode: observed.exitCode });
  if (observed.exitCode !== 0) throw Object.assign(new Problem(502, `The scheduled command exited with status ${observed.exitCode}.`, 'cron_command_failed'), { exitCode: observed.exitCode });
  return { exitCode: 0, durationMs, output: String(observed.output || '').slice(-4000) };
}

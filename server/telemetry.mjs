import { cpus, totalmem } from 'node:os';
import { readFile, statfs } from 'node:fs/promises';
import { probeDNS } from './dns-host.mjs';

/* Bounded host + container telemetry for one VPS. One sample per minute,
 * retained for 24 hours, with out-of-memory and unexpected-stop detection. */
const SAMPLE_MS = 60_000, RETENTION_SAMPLES = 1440;
const STAT_UNITS = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 };
const statCpu = text => { const match = /([\d.]+)\s*%/.exec(text || ''); return match ? Math.round(Number(match[1]) * 10) / 10 : null; };
const statBytes = text => { const match = /([\d.]+)\s*(B|KiB|MiB|GiB|TiB)\b/.exec(text || ''); return match ? Math.round(Number(match[1]) * STAT_UNITS[match[2]]) : null; };
const readAvailable = async () => {
  try { const memory = await readFile('/proc/meminfo', 'utf8'), match = /^MemAvailable:\s+(\d+)\s+kB/m.exec(memory); if (match) return Number(match[1]) * 1024; } catch {}
  return null;
};
export class Telemetry {
  constructor(plane) { this.plane = plane; this.lastAt = 0; this.running = false; this.previousCpu = null; }
  percent(value) { return value == null ? null : Math.max(0, Math.min(100, Math.round(value * 10) / 10)); }
  async containers(context) {
    let ids = [];
    try { ids = (await this.plane.driver.docker(['ps', '-aq', '--filter', 'label=drevanta.managed=true'], context, { log: () => {} })).split('\n').filter(Boolean); } catch { return []; }
    if (!ids.length) return [];
    let rows = '';
    try { rows = await this.plane.driver.docker(['inspect', ...ids, '--format', '{{.Name}}|{{index .Config.Labels "drevanta.application"}}|{{index .Config.Labels "drevanta.database"}}|{{.State.OOMKilled}}|{{.State.Running}}|{{.State.ExitCode}}|{{.RestartCount}}'], context, { log: () => {} }); } catch { return []; }
    const parsed = rows.split('\n').filter(Boolean).map(line => {
      const [name, appId, database, oom, running, exitCode, restartCount] = line.split('|');
      return { name: (name || '').replace(/^\//, ''), appId: appId || null, database: database || null, oomKilled: oom === 'true', running: running === 'true', exitCode: Number(exitCode) || 0, restartCount: Number(restartCount) || 0, cpuPercent: null, memoryBytes: null };
    });
    /* Real per-container resource usage, sampled from one bounded docker stats call.
     * When the runtime cannot report stats the fields stay null and the console shows em dashes. */
    if (parsed.length && typeof this.plane.driver.docker === 'function') {
      try {
        const stats = await this.plane.driver.docker(['stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}', ...parsed.map(item => item.name)], context, { log: () => {} });
        const table = new Map(stats.split('\n').filter(Boolean).map(line => { const [name, cpu, memory] = line.split('|'); return [(name || '').replace(/^\//, ''), [statCpu(cpu), statBytes(memory)]]; }));
        for (const item of parsed) { const [cpu, memory] = table.get(item.name) || []; if (cpu != null) item.cpuPercent = cpu; if (memory != null) item.memoryBytes = memory; }
      } catch { /* Stats are best effort; the next sample retries. */ }
    }
    return parsed;
  }
  alertsFrom(samples) {
    /* Alerts reflect the latest sample only and are reconciled against live
     * applications, so a container that exited once and was later removed (or
     * whose application was deleted) cannot linger as a ghost for 24 hours. */
    const latest = samples.at(-1);
    if (!latest) return [];
    const liveApps = new Set(this.plane.store.list('application').map(item => item.id));
    const alerts = new Map();
    for (const container of latest.containers || []) {
      if (container.oomKilled) alerts.set(container.name, { type: 'oom', container: container.name, appId: container.appId, at: latest.at, detail: `The container exited with signal ${container.exitCode} because it exceeded its memory limit.` });
      else if (!container.running && container.exitCode !== 0) alerts.set(container.name, { type: 'exited', container: container.name, appId: container.appId, at: latest.at, detail: `The container stopped unexpectedly with exit code ${container.exitCode}.` });
    }
    if (latest.dns?.ok === false) alerts.set('dns', { type: 'dns', container: 'drevanta-dns', appId: null, at: latest.at, detail: `The authoritative DNS listener has failed ${latest.dns.failures || 1} consecutive probe${(latest.dns.failures || 1) === 1 ? '' : 's'}. Zone answers no longer confirm the published serial.` });
    return [...alerts.values()].filter(alert => !alert.appId || liveApps.has(alert.appId));
  }
  /* New alerts are delivered once to the configured webhook (and mailbox when
   * one is bound), then again only after the condition clears and returns. */
  async deliverAlerts(alerts) {
    const plane = this.plane, config = plane.store.get('setting', 'alerts') || { enabled: false };
    const active = new Set();
    for (const alert of alerts) {
      const key = alert.type + ':' + (alert.container || alert.appId || '');
      active.add(key);
      if (this.deliveredAlerts?.has(key)) continue;
      (this.deliveredAlerts ||= new Map()).set(key, alert.at);
      const url = String(config.webhookUrl || '');
      if (config.enabled === true && /^https?:\/\/\S{4,500}$/.test(url)) {
        let delivered = 'failed';
        try { const response = await (plane.options.fetch || fetch)(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'drevanta.alert', alert }), signal: AbortSignal.timeout(10000) }); await response.body?.cancel().catch(() => {}); delivered = response.ok ? 'delivered' : 'status_' + response.status; } catch { delivered = 'failed'; }
        plane.store.audit({ id: 'system' }, 'alert.deliver', alert.type + ':' + delivered);
      }
      if (config.enabled === true && config.mailboxId && plane.driver?.mailClient) {
        const mailbox = plane.store.get('mailbox', config.mailboxId), email = String(config.notifyEmail || plane.store.get('owner', 'owner')?.email || '');
        if (mailbox && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
          try { await plane.driver.mailClient({ mailbox, store: plane.store, log: () => {}, signal: undefined, request: { action: 'send', message: { to: email, subject: 'Drevanta alert: ' + alert.type, text: alert.detail } } }); plane.store.audit({ id: 'system' }, 'alert.mail', alert.type + ':delivered'); } catch { plane.store.audit({ id: 'system' }, 'alert.mail', alert.type + ':failed'); }
        }
      }
    }
    for (const key of [...(this.deliveredAlerts?.keys() || [])]) if (!active.has(key)) this.deliveredAlerts.delete(key);
  }
  async collect(force = false) {
    const plane = this.plane;
    if (!plane.driver?.enabled || this.running) return;
    if (!force && Date.now() - this.lastAt < SAMPLE_MS) return;
    this.running = true;
    try {
      const context = { signal: AbortSignal.timeout(20000), log: () => {} };
      const processors = cpus(), total = processors.reduce((n, cpu) => n + Object.values(cpu.times).reduce((a, b) => a + b, 0), 0), idle = processors.reduce((n, cpu) => n + cpu.times.idle, 0);
      const deltaTotal = total - (this.previousCpu?.total || 0), cpuPercent = this.previousCpu && deltaTotal > 0 ? this.percent(100 * (1 - (idle - this.previousCpu.idle) / deltaTotal)) : null;
      this.previousCpu = { total, idle };
      const available = await readAvailable() ?? totalmem();
      let disk = null;
      try { const fs = await statfs(plane.store.directory); disk = { totalBytes: fs.blocks * fs.bsize, availableBytes: fs.bavail * fs.bsize }; } catch {}
      const containers = await this.containers(context);
      let dns = null;
      try { const probe = await probeDNS(plane); if (probe) dns = { ok: probe.ok, failures: probe.failures }; } catch { /* The probe must never break sampling. */ }
      const bucket = Math.floor(Date.now() / SAMPLE_MS);
      const sample = plane.store.put('metric', { id: `metric_${bucket}`, at: new Date().toISOString(), cpuPercent, memory: { totalBytes: totalmem(), availableBytes: available }, ...(disk ? { disk } : {}), containers, ...(dns ? { dns } : {}) });
      this.lastAt = Date.now();
      if (dns) await this.deliverAlerts(this.alertsFrom([sample]));
      if (Date.now() - (this.lastDatabaseSizeAt || 0) >= 5 * SAMPLE_MS) {
        this.lastDatabaseSizeAt = Date.now();
        for (const database of plane.store.list('database').filter(item => item.state === 'ready')) {
          const sizeBytes = await plane.driver.databaseSize?.(database, context);
          if (sizeBytes != null) plane.store.put('database', { ...plane.store.get('database', database.id), sizeBytes, measuredAt: new Date().toISOString() });
        }
      }
      const stale = plane.store.list('metric').filter(item => !item.at || Date.now() - Date.parse(item.at) > RETENTION_SAMPLES * SAMPLE_MS || item.id > sample.id);
      for (const item of stale) plane.store.remove('metric', item.id);
      if (plane.store.list('metric').length > RETENTION_SAMPLES) for (const item of plane.store.list('metric').slice(0, plane.store.list('metric').length - RETENTION_SAMPLES)) plane.store.remove('metric', item.id);
      return sample;
    } catch { /* Telemetry must never break the worker; the next tick retries. */ }
    finally { this.running = false; }
  }
  history(hours = 24) {
    const bounded = Math.max(1, Math.min(24, Number(hours) || 24));
    const cutoff = Date.now() - bounded * 3600_000;
    return this.plane.store.list('metric').filter(item => item.at && Date.parse(item.at) >= cutoff);
  }
}

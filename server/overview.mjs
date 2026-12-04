import { cpus, freemem, totalmem, hostname, uptime } from 'node:os';
import { readFile, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { owner } from './security.mjs';

export async function overview(plane, actor) {
  owner(actor);
  const processors = cpus(), total = processors.reduce((n, cpu) => n + Object.values(cpu.times).reduce((a, b) => a + b, 0), 0), idle = processors.reduce((n, cpu) => n + cpu.times.idle, 0);
  const previous = plane.overviewCpu, delta = previous && total - previous.total;
  plane.overviewCpu = { total, idle };
  let available = freemem();
  try { const memory = await readFile('/proc/meminfo', 'utf8'), match = /^MemAvailable:\s+(\d+)\s+kB/m.exec(memory); if (match) available = Number(match[1]) * 1024; } catch {}
  let disk = null;
  try { const fs = await statfs(plane.store.directory); disk = { totalBytes: fs.blocks * fs.bsize, availableBytes: fs.bavail * fs.bsize, usedBytes: (fs.blocks - fs.bfree) * fs.bsize }; } catch {}
  const account = plane.store.get('owner', 'owner');
  const metrics = plane.telemetry?.history(24) || [];
  const latest = metrics.at(-1) || null;
  const alerts = plane.telemetry?.alertsFrom(metrics) || [];
  let backup = null;
  try { backup = JSON.parse(await readFile(join(plane.store.directory, 'backups', 'status.json'), 'utf8')); } catch { backup = null; }
  return {
    server: { name: hostname(), cpuCount: processors.length, cpuPercent: delta > 0 ? Math.max(0, Math.min(100, 100 * (1 - (idle - previous.idle) / delta))) : null, memory: { totalBytes: totalmem(), availableBytes: available, usedBytes: totalmem() - available }, disk, uptimeSeconds: uptime() },
    administrator: { username: account.username, email: account.email || null, mfaEnabled: !!account.mfaEnabled },
    workspaceRoot: join(plane.store.directory, 'projects'),
    observedAt: new Date().toISOString(),
    historyAvailable: metrics.length > 1,
    telemetry: {
      sampledAt: latest?.at || null, retentionHours: 24, samples: metrics.length,
      containers: latest?.containers || [], alerts,
      latest: latest ? { cpuPercent: latest.cpuPercent, memoryUsedBytes: (latest.memory?.totalBytes || 0) - (latest.memory?.availableBytes ?? 0), memoryTotalBytes: latest.memory?.totalBytes || null, diskUsedBytes: latest.disk ? latest.disk.totalBytes - latest.disk.availableBytes : null, diskTotalBytes: latest.disk?.totalBytes || null } : null,
    },
    backup: backup ? { lastAttemptAt: backup.at || null, state: backup.state || null, target: backup.target || null, retained: backup.retained ?? null, bytes: backup.bytes ?? null, error: backup.error || null } : { state: 'never', target: null },
  };
}

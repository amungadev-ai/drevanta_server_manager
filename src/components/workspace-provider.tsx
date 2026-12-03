'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { initialApps, initialDeployments, initialDomains, palettes, type AppRecord, type Deployment, type DomainRecord } from '@/lib/demo-data';
import { IconButton } from './ui';

type Preferences = { palette: string; mode: 'light' | 'dark'; density: 'compact' | 'comfortable'; workspaceName: string };
type Workspace = {
  apps: AppRecord[]; deployments: Deployment[]; domains: DomainRecord[]; preferences: Preferences;
  addDomain: (domain: DomainRecord) => void;
  setPreferences: (value: Partial<Preferences>) => void;
  addApp: (app: AppRecord) => void; updateApp: (id: string, value: Partial<AppRecord>) => void;
  simulateDeploy: (id: string) => void; notify: (message: string) => void; openCreate: () => void;
  createOpen: boolean; setCreateOpen: (value: boolean) => void; reset: () => void;
};
const Context = createContext<Workspace | null>(null);
const defaults: Preferences = { palette: 'original', mode: 'light', density: 'compact', workspaceName: 'Personal workspace' };
const key = 'drevanta-next-v1.1';
const isApp = (a: unknown): a is AppRecord => {
  if (!a || typeof a !== 'object') return false;
  const v = a as Record<string, unknown>;
  return ['id', 'name', 'framework', 'repo', 'branch', 'domain', 'status', 'time', 'commit'].every(k => typeof v[k] === 'string') && ['Next.js', 'Node.js', 'Docker'].includes(v.framework as string) && ['Ready', 'Running', 'Draft', 'Building', 'Stopped'].includes(v.status as string);
};
const isDeployment = (a: unknown): a is Deployment => !!a && typeof a === 'object' && ['id','app','branch','commit','hash','status','time','duration'].every(k => typeof (a as Record<string, unknown>)[k] === 'string');

function ToastMessage({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  const remaining = useRef(4000), started = useRef(0), timer = useRef<ReturnType<typeof setTimeout> | null>(null), dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  function resume() { if (timer.current) clearTimeout(timer.current); started.current = Date.now(); timer.current = setTimeout(() => dismiss.current(), remaining.current); }
  function pause() { if (timer.current) { clearTimeout(timer.current); timer.current = null; remaining.current = Math.max(0, remaining.current - (Date.now() - started.current)); } }
  useEffect(() => { resume(); return () => { if (timer.current) clearTimeout(timer.current); }; }, []);
  return <div className="toast" role="status" onMouseEnter={pause} onMouseLeave={resume} onFocus={pause} onBlur={resume}><CheckCircle2 size={18} /><span>{message}</span><IconButton label="Dismiss notification" onClick={onDismiss}><X size={16} /></IconButton></div>;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [apps, setApps] = useState(initialApps), [deployments, setDeployments] = useState(initialDeployments);
  const [domains, setDomains] = useState(initialDomains);
  const [preferences, setPrefs] = useState<Preferences>(defaults), [ready, setReady] = useState(false), [createOpen, setCreateOpen] = useState(false);
  const [toasts, setToasts] = useState<{ id: string; message: string }[]>([]);
  const running = useRef(new Set<string>()), jobs = useRef(new Set<ReturnType<typeof setTimeout>>());
  function notify(message: string) { setToasts(items => [...items, { id: crypto.randomUUID(), message }]); }
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const saved = JSON.parse(raw);
        if (Array.isArray(saved.apps) && saved.apps.every(isApp)) setApps(saved.apps.map((a: AppRecord) => a.status === 'Building' ? { ...a, status: 'Ready' } : a));
        if (Array.isArray(saved.deployments) && saved.deployments.every(isDeployment)) setDeployments(saved.deployments);
        if (Array.isArray(saved.domains) && saved.domains.every((d: DomainRecord) => typeof d.id === 'string' && typeof d.name === 'string' && typeof d.appId === 'string' && typeof d.ssl === 'boolean' && ['Active', 'Pending DNS'].includes(d.status))) setDomains(saved.domains);
        if (saved.preferences) {
          const p = saved.preferences;
          setPrefs({ palette: palettes.some(x => x.value === p.palette) ? p.palette : defaults.palette, mode: p.mode === 'dark' ? 'dark' : 'light', density: p.density === 'comfortable' ? 'comfortable' : 'compact', workspaceName: typeof p.workspaceName === 'string' ? p.workspaceName.slice(0, 60) : defaults.workspaceName });
        }
      }
    } catch { /* Corrupt or unavailable browser storage falls back to the supplied sample. */ }
    setReady(true);
    return () => { jobs.current.forEach(clearTimeout); };
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.palette = preferences.palette; root.dataset.mode = preferences.mode; root.dataset.density = preferences.density;
    if (ready) { try { localStorage.setItem(key, JSON.stringify({ apps, deployments, domains, preferences })); } catch { /* The current session remains usable. */ } }
  }, [apps, deployments, domains, preferences, ready]);
  function updateApp(id: string, value: Partial<AppRecord>) { setApps(items => items.map(a => a.id === id ? { ...a, ...value } : a)); }
  function simulateDeploy(id: string) {
    const app = apps.find(a => a.id === id); if (!app || running.current.has(id)) return;
    running.current.add(id); updateApp(id, { status: 'Building' });
    const job = setTimeout(() => {
      updateApp(id, { status: 'Ready', time: 'Just now' });
      setDeployments(list => [{ id: crypto.randomUUID(), app: app.name, branch: app.branch, commit: 'Manual demo deployment', hash: 'demo', status: 'Ready', time: 'Just now', duration: '2s' }, ...list]);
      running.current.delete(id); jobs.current.delete(job); notify(`Demo deployment completed for ${app.name}.`);
    }, 1800);
    jobs.current.add(job);
  }
  function reset() { jobs.current.forEach(clearTimeout); jobs.current.clear(); running.current.clear(); setApps(initialApps); setDeployments(initialDeployments); setDomains(initialDomains); setPrefs(defaults); notify('Demo workspace restored.'); }
  return <Context.Provider value={{ apps, deployments, domains, addDomain: domain => setDomains(items => [...items, domain]), preferences, setPreferences: value => setPrefs(p => ({ ...p, ...value })), addApp: app => setApps(a => [...a, app]), updateApp, simulateDeploy, notify, openCreate: () => setCreateOpen(true), createOpen, setCreateOpen, reset }}>
    {children}<div className="toast-region" aria-live="polite">{toasts.slice(0, 3).map(toast => <ToastMessage key={toast.id} message={toast.message} onDismiss={() => setToasts(items => items.filter(t => t.id !== toast.id))} />)}</div>
  </Context.Provider>;
}
export function useWorkspace() { const value = useContext(Context); if (!value) throw new Error('WorkspaceProvider is required'); return value; }

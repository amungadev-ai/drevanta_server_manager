'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { GitBranch, Github, Copy, Rocket, Play, Square, ChevronLeft, Globe2, Clock3 } from 'lucide-react';
import { AppLogo } from './application-card';
import { useWorkspace } from './workspace-provider';
import { Badge, Button, Card, EmptyState, StatusBadge, Tabs } from './ui';
import { DeploymentTable } from './deployments';

export function ApplicationDetail({ id }: { id: string }) {
  const { apps, updateApp, simulateDeploy, notify } = useWorkspace(), app = apps.find(a => a.id === id);
  const [domain, setDomain] = useState(app?.domain || ''), [error, setError] = useState('');
  useEffect(() => { setDomain(app?.domain || ''); }, [app?.domain]);
  if (!app) return <Card><EmptyState title="Application not found" description="This draft may belong to another browser session."><Link className="button" href="/applications/">All applications</Link></EmptyState></Card>;
  const stopped = app.status === 'Stopped', busy = app.status === 'Building';
  async function copyDomain() { try { await navigator.clipboard.writeText(app!.domain); notify('Application domain copied.'); } catch { notify('Copy is unavailable here. Select the domain text to copy it.'); } }
  function save(e: FormEvent) { e.preventDefault(); if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)) { setError('Enter a valid hostname, such as app.example.com.'); return; } updateApp(id, { domain }); setError(''); notify('Demo application settings saved.'); }
  return <div className="page-stack"><Link href="/applications/" className="back-link"><ChevronLeft size={16} />All applications</Link><div className="application-heading"><AppLogo framework={app.framework} /><div><h1 tabIndex={-1}>{app.name}</h1><p>{app.framework}<span>·</span><GitBranch size={14} />{app.branch}<span>·</span>Production</p></div><StatusBadge status={app.status} /><div className="heading-actions"><Button disabled={busy} onClick={() => { updateApp(id, { status: stopped ? 'Ready' : 'Stopped' }); notify(`Demo application ${stopped ? 'started' : 'stopped'}.`); }}>{stopped ? <Play size={15} /> : <Square size={14} />}{stopped ? 'Start demo app' : 'Stop demo app'}</Button><Button variant="primary" busy={busy} onClick={() => simulateDeploy(id)}><Rocket size={16} />{busy ? 'Simulating…' : 'Simulate deployment'}</Button></div></div>
    <Tabs label="Application sections" items={[
      { id: 'overview', label: 'Overview', content: <div className="page-stack"><div className="detail-metrics">{[['CPU usage', stopped ? '0%' : '4%'], ['Memory', stopped ? '0 MB' : '128 MB'], ['Uptime', stopped ? 'Stopped' : '3d 12h'], ['Last deployment', app.time]].map(([label, value]) => <Card key={label}><p className="label">{label}</p><strong className="detail-value">{value}</strong></Card>)}</div><div className="two-column"><Card><h2 className="card-heading">Application details</h2><div className="details-list"><div><span className="inline-icon"><Globe2 size={15} />Domain</span><span className="break-word">{app.domain}</span><Button size="small" variant="ghost" onClick={copyDomain}><Copy size={14} />Copy</Button></div><div><span>Framework</span><span>{app.framework}</span></div><div><span>Environment</span><Badge>Production</Badge></div><div><span>Region</span><span>Amsterdam · NL</span></div></div></Card><Card><h2 className="card-heading">Source & release</h2><div className="details-list"><div><span className="inline-icon"><Github size={15} />Repository</span><span className="break-word">{app.repo}</span></div><div><span>Branch</span><span className="inline-icon"><GitBranch size={14} />{app.branch}</span></div><div><span>Latest commit</span><span>{app.commit}</span></div><div><span className="inline-icon"><Clock3 size={14} />Updated</span><span>{app.time}</span></div></div></Card></div><p className="supporting-note">Runtime measurements and operations are simulated in this demo workspace.</p></div> },
      { id: 'deployments', label: 'Deployments', content: <DeploymentTable appName={app.name} /> },
      { id: 'logs', label: 'Logs', content: <Card><h2 className="card-heading">Runtime output <Badge>Sample</Badge></h2><pre className="terminal">{stopped ? '[demo] Application is stopped.' : `[demo] ${app.framework} runtime started\n[demo] Listening on port 3000\n[demo] GET / 200 · 24ms\n[demo] GET /api/health 200 · 3ms\n[demo] Application healthy`}</pre><p className="field-help">A static preview of the application log format.</p></Card> },
      { id: 'settings', label: 'Settings', content: <Card className="form-card"><h2 className="card-heading">Application settings</h2><form className="form-stack" onSubmit={save} noValidate><div className="field"><label htmlFor="application-domain">Domain reference</label><input id="application-domain" value={domain} onChange={e => setDomain(e.target.value)} aria-invalid={!!error} aria-describedby="domain-help" /><p id="domain-help" className={error ? 'field-error' : 'field-help'}>{error || 'Updates the local demo reference. DNS is not changed.'}</p></div><div className="field"><label htmlFor="node-env">Environment</label><input id="node-env" value="NODE_ENV=production" readOnly className="mono" /></div><div><Button variant="primary" type="submit">Save settings</Button></div></form></Card> },
    ]} />
  </div>;
}

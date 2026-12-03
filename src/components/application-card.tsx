'use client';

import Link from 'next/link';
import { GitBranch, Github, Code2, Box } from 'lucide-react';
import { initialApps, type AppRecord } from '@/lib/demo-data';
import { StatusBadge } from './ui';

export const appHref = (app: AppRecord) => initialApps.some(a => a.id === app.id) ? `/applications/${app.id}/` : `/applications/manage/?id=${encodeURIComponent(app.id)}`;
export function AppLogo({ framework }: { framework: string }) {
  return <span className={`app-logo ${framework === 'Node.js' ? 'app-logo--node' : ''}`}>{framework === 'Next.js' ? <span className="next-mark">N</span> : framework === 'Docker' ? <Box size={21} /> : <Code2 size={21} />}</span>;
}
export function ApplicationCard({ app, sample = false }: { app: AppRecord; sample?: boolean }) {
  const content = <><div className="app-card-header"><AppLogo framework={app.framework} /><div className="app-identity"><h3>{app.name}</h3><span className="app-domain">{app.domain}</span></div><StatusBadge status={app.status} /></div><div className="app-card-body"><span className="framework-label">{app.framework}</span><span><GitBranch size={14} />{app.branch}</span><span className="environment">Production</span></div><div className="app-repository"><Github size={14} /><span>{app.repo}</span></div><div className="app-card-footer"><span>{app.status === 'Draft' ? 'Created' : 'Deployed'} {app.time}</span><span className="app-manage">Manage application</span></div></>;
  return sample ? <article className="application-card">{content}</article> : <Link className="application-card" href={appHref(app)} aria-label={`Manage ${app.name}`}>{content}</Link>;
}

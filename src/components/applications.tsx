'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Plus, LayoutGrid, List, ArrowDownAZ, GitBranch } from 'lucide-react';
import { useWorkspace } from './workspace-provider';
import { ApplicationCard, AppLogo, appHref } from './application-card';
import { Button, Card, EmptyState, PageHeading, SearchField, SegmentedControl, Select, StatusBadge } from './ui';

export function Applications() {
  const { apps, openCreate } = useWorkspace();
  const [query, setQuery] = useState(''), [framework, setFramework] = useState('all'), [view, setView] = useState('grid'), [sort, setSort] = useState<'asc' | 'desc'>('asc'), [page, setPage] = useState(1);
  const filtered = apps.filter(a => (framework === 'all' || a.framework === framework) && `${a.name} ${a.domain} ${a.repo}`.toLowerCase().includes(query.toLowerCase())).sort((a, b) => sort === 'asc' ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name));
  const count = filtered.length, pageSize = 6, totalPages = Math.max(1, Math.ceil(count / pageSize)), current = Math.min(page, totalPages), visible = filtered.slice((current - 1) * pageSize, current * pageSize);
  function clear() { setQuery(''); setFramework('all'); setPage(1); }
  return <div className="page-stack"><PageHeading title="Applications" description="Your projects, from first commit to production."><Button variant="primary" onClick={openCreate}><Plus size={17} />New application</Button></PageHeading>
    <div className="collection-controls"><div className="collection-toolbar"><SegmentedControl label="Filter by framework" value={framework} onChange={v => { setFramework(v); setPage(1); }} options={[{ value: 'all', label: 'All applications' }, ...['Next.js', 'Node.js', 'Docker'].map(v => ({ value: v, label: v }))]} /><div className="toolbar-right"><SearchField label="Search applications" placeholder="Search applications…" value={query} onChange={v => { setQuery(v); setPage(1); }} /><SegmentedControl label="Application view" value={view} onChange={setView} options={[{ value: 'grid', label: 'Cards', icon: <LayoutGrid size={15} /> }, { value: 'list', label: 'List', icon: <List size={15} /> }]} /></div></div>
    <div className="results-summary"><span aria-live="polite">{count} {count === 1 ? 'application' : 'applications'}{query ? ` matching “${query}”` : ''}</span><Select label="Sort applications" compact value={sort} onChange={v => { setSort(v as 'asc' | 'desc'); setPage(1); }} options={[{ value: 'asc', label: 'Name: A–Z' }, { value: 'desc', label: 'Name: Z–A' }]} /></div></div>
    {!count ? <Card><EmptyState title={apps.length ? 'No matching applications' : 'Your next project starts here'} description={apps.length ? 'Try a different name or framework.' : 'Create an application to start organizing your projects.'}><Button onClick={apps.length ? clear : openCreate}>{apps.length ? 'Clear filters' : 'Create application'}</Button></EmptyState></Card> : view === 'grid' ? <div className="app-grid">{visible.map(app => <ApplicationCard key={app.id} app={app} />)}</div> : <Card padded={false}><div className="table-wrap" tabIndex={0} role="region" aria-label="Applications"><table><thead><tr><th aria-sort={sort === 'asc' ? 'ascending' : 'descending'}><button className="table-sort" onClick={() => { setSort(sort === 'asc' ? 'desc' : 'asc'); setPage(1); }}>Application<ArrowDownAZ size={14} /></button></th><th>Framework</th><th>Branch</th><th>Status</th><th>Updated</th></tr></thead><tbody>{visible.map(app => <tr key={app.id}><td><Link href={appHref(app)} className="table-app"><AppLogo framework={app.framework} /><span><strong>{app.name}</strong><small>{app.domain}</small></span></Link></td><td>{app.framework}</td><td><span className="inline-icon"><GitBranch size={14} />{app.branch}</span></td><td><StatusBadge status={app.status} /></td><td className="muted">{app.time}</td></tr>)}</tbody></table></div></Card>}
    {count > pageSize && <div className="pagination"><span aria-live="polite">{(current - 1) * pageSize + 1}–{Math.min(current * pageSize, count)} of {count}</span><div><Button size="small" disabled={current === 1} onClick={() => setPage(p => p - 1)}>Previous</Button><span>Page {current} of {totalPages}</span><Button size="small" disabled={current === totalPages} onClick={() => setPage(p => p + 1)}>Next</Button></div></div>}
    <p className="supporting-note">Application drafts and demo changes are stored in this browser. Open an application to explore its settings and deployment preview.</p>
  </div>;
}

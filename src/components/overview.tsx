'use client';

import Link from 'next/link';
import { Plus, Server, ShieldCheck, Rocket, Clock3, Database, Globe2, Layers3, Check } from 'lucide-react';
import { useWorkspace } from './workspace-provider';
import { Button, Card, PageHeading, SectionHeading } from './ui';
import { ApplicationCard } from './application-card';
import { MetricCards } from './metrics';

export function Overview() {
  const { apps, deployments, domains, openCreate } = useWorkspace();
  const activities = [{ icon: Rocket, title: deployments[0]?.app || 'portfolio', text: 'deployed successfully', detail: 'Production · main', time: deployments[0]?.time || '24m ago' }, { icon: ShieldCheck, title: 'SSL certificate', text: 'renewed automatically', detail: 'portfolio.example.com', time: '1h ago' }, { icon: Clock3, title: 'Database cleanup', text: 'completed', detail: 'Cron job · api-service', time: '2h ago' }];
  return <div className="page-stack"><PageHeading title="Overview" description="Everything you host, all in one place."><Button variant="primary" onClick={openCreate}><Plus size={17} />New application</Button></PageHeading>
    <section className="server-banner" aria-label="Sample server status"><span className="server-banner-icon"><Server size={26} /><span><Check size={10} /></span></span><div className="server-banner-copy"><h2>Your server is in a good place.</h2><p>Leaseweb VPS <span>·</span> 4 vCPU <span>·</span> 6 GiB RAM <span>·</span> 100 GB SSD</p></div><div className="server-banner-status"><span><i className="online-dot" />All systems operational</span><Link href="/monitoring/">View server details</Link></div></section>
    <MetricCards />
    <section><SectionHeading title="Your applications" count={apps.length}><Link className="text-action" href="/applications/">View all applications</Link></SectionHeading><div className="app-grid">{apps.slice(0, 3).map(app => <ApplicationCard app={app} key={app.id} />)}</div></section>
    <div className="dashboard-lower"><Card padded={false}><div className="panel-heading"><h2>Recent activity</h2><Link className="text-action" href="/deployments/">View deployments</Link></div><div className="activity-list">{activities.map((a, i) => <div className="activity-item" key={i}><span className="activity-icon"><a.icon size={16} /></span><div><p><strong>{a.title}</strong> {a.text}</p><span>{a.detail}</span></div><time>{a.time}</time></div>)}</div></Card>
    <Card padded={false}><div className="panel-heading"><h2>Your infrastructure</h2><span className="metadata">At a glance</span></div>{[{ icon: Database, title: 'Databases', detail: 'MySQL & PostgreSQL', count: 2, href: '/databases/' }, { icon: Globe2, title: 'Domains', detail: 'Connected & pending domains', count: domains.length, href: '/domains/' }, { icon: Layers3, title: 'Applications', detail: 'Your production projects', count: apps.length, href: '/applications/' }].map(item => <Link href={item.href} className="infrastructure-row" key={item.title}><span className="infrastructure-icon"><item.icon size={18} /></span><span><strong>{item.title}</strong><small>{item.detail}</small></span><span className="infrastructure-count">{item.count}</span></Link>)}</Card></div>
    <div className="workspace-note"><ShieldCheck size={15} /><span>Sample infrastructure data. Explore freely; changes stay in this browser.</span><Link href="/design-system/">Explore the design system</Link></div>
  </div>;
}

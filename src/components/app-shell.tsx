'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { LayoutDashboard, Activity, Layers3, Rocket, Globe2, Database, SwatchBook, Settings2, Search, Sun, Moon, Menu, X, ChevronsUpDown, Server, PanelTop, ExternalLink, Command, Check } from 'lucide-react';
import { navigation, palettes } from '@/lib/demo-data';
import { useWorkspace } from './workspace-provider';
import { Badge, Button, Dialog, IconButton, SearchField, Select } from './ui';
import { NewApplicationDialog } from './new-application-dialog';
import { appHref } from './application-card';

const icons = { overview: LayoutDashboard, monitoring: Activity, applications: Layers3, deployments: Rocket, domains: Globe2, databases: Database, design: SwatchBook, settings: Settings2 };

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname(), { apps, preferences } = useWorkspace();
  return <>
    <a className="brand" href="/" onClick={onNavigate}><span className="brand-symbol"><span /><span /><span /></span>Drevanta<span className="brand-dot">.</span></a>
    <a href="/settings/" className="workspace-switch" onClick={onNavigate}><span className="workspace-avatar">P</span><span><strong>{preferences.workspaceName}</strong><small>Personal account</small></span><ChevronsUpDown size={15} /></a>
    <nav className="sidebar-nav" aria-label="Main navigation">{['Workspace', 'Hosting', 'Workspace tools'].map(group => <div className="nav-group" key={group}><p className="nav-label">{group}</p>{navigation.filter(n => n.group === group).map(item => {
      const Icon = icons[item.icon as keyof typeof icons]; const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
      return <a key={item.href} href={item.href} className={`nav-item ${active ? 'is-current' : ''}`} aria-current={active ? 'page' : undefined} onClick={onNavigate}><Icon size={18} /><span>{item.label}</span>{item.href === '/applications/' && <span className="nav-count">{apps.length}</span>}{item.href === '/design-system/' && <span className="nav-version">1.1</span>}</a>;
    })}</div>)}</nav>
    <div className="sidebar-bottom"><div className="server-mini"><div><Server size={16} /><strong>Leaseweb VPS</strong><span className="online-dot" /></div><p>4 vCPU <span>·</span> 6 GiB RAM <span>·</span> 100 GB</p></div><a className="reference-link" href="/reference/prototype-v1.7.html" target="_blank" rel="noreferrer">Original prototype<ExternalLink size={14} /></a><div className="profile"><span className="profile-avatar">SA</span><div><strong>Server admin</strong><small>Personal account</small></div><span className="profile-check"><Check size={13} /></span></div></div>
  </>;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname(), router = useRouter(), { preferences, setPreferences, apps } = useWorkspace();
  const [drawerOpen, setDrawerOpen] = useState(false), [searchOpen, setSearchOpen] = useState(false), [query, setQuery] = useState('');
  const drawer = useRef<HTMLDialogElement>(null), menuButton = useRef<HTMLButtonElement>(null), previousPath = useRef(pathname);
  const current = navigation.find(n => n.href === '/' ? pathname === '/' : pathname.startsWith(n.href));
  useEffect(() => {
    function key(e: KeyboardEvent) { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (document.querySelector('dialog[open]')) return; setSearchOpen(p => !p); } }
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (previousPath.current !== pathname) { previousPath.current = pathname; document.querySelector<HTMLElement>('h1')?.focus(); }
  }, [pathname]);
  useEffect(() => {
    if (!drawerOpen || !drawer.current) return;
    drawer.current.showModal(); const overflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    const media = window.matchMedia('(min-width: 951px)'); const close = () => { if (media.matches) setDrawerOpen(false); }; media.addEventListener('change', close);
    return () => { drawer.current?.close(); document.body.style.overflow = overflow; menuButton.current?.focus(); media.removeEventListener('change', close); };
  }, [drawerOpen]);
  const results = [...navigation.map(n => ({ title: n.label, detail: 'Workspace page', href: n.href })), ...apps.map(a => ({ title: a.name, detail: `${a.framework} application`, href: appHref(a) }))].filter(r => `${r.title} ${r.detail}`.toLowerCase().includes(query.toLowerCase()));
  return <>
    <a className="skip-link" href="#main">Skip to content</a>
    <aside className="sidebar"><Sidebar /></aside>
    <dialog className="sidebar drawer" ref={drawer} aria-label="Workspace navigation" onCancel={e => { e.preventDefault(); setDrawerOpen(false); }} onClick={e => { if (e.target === drawer.current && e.clientX > drawer.current.getBoundingClientRect().right) setDrawerOpen(false); }}><div className="drawer-close"><IconButton label="Close navigation" onClick={() => setDrawerOpen(false)}><X size={20} /></IconButton></div><Sidebar onNavigate={() => { setDrawerOpen(false); requestAnimationFrame(() => document.querySelector<HTMLElement>('h1')?.focus()); }} /></dialog>
    <div className="workspace-shell"><header className="topbar"><div className="breadcrumb"><button className="icon-button mobile-menu" ref={menuButton} aria-label="Open navigation" onClick={() => setDrawerOpen(true)}><Menu size={20} /></button><span className="breadcrumb-workspace">Workspace</span><span className="breadcrumb-slash">/</span><span>{current?.label || 'Application'}</span></div><div className="topbar-actions"><button className="search-trigger" onClick={() => { setSearchOpen(true); setQuery(''); }}><Search size={16} /><span>Find anything…</span><kbd><Command size={11} />K</kbd></button><div className="topbar-theme"><Select label="Color palette" compact value={preferences.palette} options={palettes} onChange={palette => setPreferences({ palette })} /></div><IconButton label={`Switch to ${preferences.mode === 'light' ? 'dark' : 'light'} mode`} onClick={() => setPreferences({ mode: preferences.mode === 'light' ? 'dark' : 'light' })}>{preferences.mode === 'light' ? <Moon size={18} /> : <Sun size={18} />}</IconButton><span className="topbar-separator" /><button className="density-toggle" onClick={() => setPreferences({ density: preferences.density === 'compact' ? 'comfortable' : 'compact' })} aria-label={`Density: ${preferences.density}. Switch density.`}><PanelTop size={16} /><span>{preferences.density === 'compact' ? 'Compact' : 'Comfortable'}</span></button><Badge>Demo</Badge></div></header>
    <main id="main" className="main-content">{children}</main><footer className="page-footer"><span>Your infrastructure. Clearly managed.</span><span>Demo workspace · saved on this device</span></footer></div>
    <NewApplicationDialog />
    <Dialog open={searchOpen} onClose={() => setSearchOpen(false)} title="Find in your workspace" description="Search applications and pages. Ctrl or ⌘ K opens this search."><SearchField label="Workspace search" value={query} onChange={setQuery} placeholder="Search pages or applications" /><div className="command-results">{results.map(result => <button key={result.href} onClick={() => { setSearchOpen(false); window.location.assign(result.href); }}><span><strong>{result.title}</strong><small>{result.detail}</small></span><Search size={16} /></button>)}{!results.length && <p className="muted">No results for “{query}”.</p>}</div></Dialog>
  </>;
}

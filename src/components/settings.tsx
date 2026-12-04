'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { RotateCcw, Save } from 'lucide-react';
import { useWorkspace } from './workspace-provider';
import { palettes } from '@/lib/demo-data';
import { Button, Card, Dialog, PageHeading, SegmentedControl, Select } from './ui';

export function Settings() {
  const { preferences, setPreferences, notify, reset } = useWorkspace();
  const [name, setName] = useState(preferences.workspaceName), [error, setError] = useState(''), [confirm, setConfirm] = useState(false);
  useEffect(() => { setName(preferences.workspaceName); }, [preferences.workspaceName]);
  function save(e: FormEvent) { e.preventDefault(); if (!name.trim()) { setError('Enter a workspace name.'); document.getElementById('workspace-name')?.focus(); return; } setPreferences({ workspaceName: name.trim() }); setError(''); notify('Workspace name saved.'); }
  return <div className="page-stack"><PageHeading title="Settings" description="Make this workspace feel like yours." /><Card className="form-card"><h2 className="card-heading">Workspace</h2><form className="form-stack" noValidate onSubmit={save}><div className="field"><label htmlFor="workspace-name">Workspace name</label><input id="workspace-name" value={name} maxLength={60} onChange={e => setName(e.target.value)} aria-invalid={!!error} aria-describedby="workspace-name-help" /><p id="workspace-name-help" className={error ? 'field-error' : 'field-help'}>{error || 'Shown in your workspace navigation.'}</p></div><div><Button type="submit" variant="primary"><Save size={16} />Save workspace</Button></div></form></Card>
    <Card className="form-card"><h2 className="card-heading">Appearance</h2><p className="section-description">Preferences apply immediately and are saved on this device.</p><div className="settings-rows"><div><div><h3>Palette</h3><p>Five identities, one semantic system.</p></div><Select label="Workspace palette" value={preferences.palette} onChange={palette => setPreferences({ palette })} options={palettes} /></div><div><div><h3>Dark mode</h3><p>Keep the interface comfortable after hours.</p></div><label className="switch-label"><input type="checkbox" role="switch" aria-label="Dark mode" checked={preferences.mode === 'dark'} onChange={e => setPreferences({ mode: e.target.checked ? 'dark' : 'light' })} /><span className="switch-track" /><span>{preferences.mode === 'dark' ? 'On' : 'Off'}</span></label></div><div><div><h3>Density</h3><p>Adjust spacing while keeping text readable.</p></div><SegmentedControl label="Workspace density" value={preferences.density} onChange={density => setPreferences({ density: density as 'compact' | 'comfortable' })} options={[{ value: 'compact', label: 'Compact' }, { value: 'comfortable', label: 'Comfortable' }]} /></div></div></Card>
    <Card className="form-card"><h2 className="card-heading">Demo workspace</h2><p className="section-description">Restore the original applications, domains, deployment history, and appearance preferences. This clears local demo changes.</p><Button onClick={() => setConfirm(true)}><RotateCcw size={16} />Reset demo workspace</Button></Card>
    <Dialog open={confirm} onClose={() => setConfirm(false)} title="Reset this demo workspace?" description="Your local draft applications, domain references, and preferences will be replaced by the original sample data." danger footer={<><Button data-initial-focus onClick={() => setConfirm(false)}>Cancel</Button><Button variant="danger" onClick={() => { reset(); setConfirm(false); }}>Reset workspace</Button></>} />
  </div>;
}

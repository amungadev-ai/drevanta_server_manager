'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { Layers3, Github } from 'lucide-react';
import { useWorkspace } from './workspace-provider';
import { Button, Dialog, Select } from './ui';
import type { Framework } from '@/lib/demo-data';

export function NewApplicationDialog() {
  const { createOpen, setCreateOpen, addApp, apps, notify } = useWorkspace();
  const [name, setName] = useState(''), [repo, setRepo] = useState(''), [framework, setFramework] = useState<Framework>('Next.js');
  const [errors, setErrors] = useState<Record<string, string>>({}); const id = useId();
  useEffect(() => { if (createOpen) { setName(''); setRepo(''); setFramework('Next.js'); setErrors({}); } }, [createOpen]);
  function submit(e: FormEvent) {
    e.preventDefault(); const error: Record<string, string> = {};
    if (!/^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(name)) error.name = 'Use 1–48 lowercase letters, numbers, or hyphens; start and end with a letter or number.';
    else if (apps.some(a => a.name === name)) error.name = 'An application with this name already exists.';
    if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) error.repo = 'Enter a repository as owner/repository.';
    setErrors(error);
    if (Object.keys(error).length) { requestAnimationFrame(() => document.getElementById(`${id}-${Object.keys(error)[0]}`)?.focus()); return; }
    addApp({ id: name, name, framework, repo: repo || 'No repository connected', branch: 'main', domain: `${name}.drevanta.example`, status: 'Draft', time: 'Just now', commit: 'Application created' });
    setCreateOpen(false); notify(`${name} added as a draft in this demo workspace.`);
  }
  return <Dialog open={createOpen} onClose={() => setCreateOpen(false)} title="New application" description="Give your next project a place in your workspace." footer={<><Button onClick={() => setCreateOpen(false)}>Cancel</Button><Button type="submit" form={`${id}-form`} variant="primary"><Layers3 size={16} />Create application</Button></>}>
    <form id={`${id}-form`} className="form-stack" noValidate onSubmit={submit}>
      <div className="field"><label htmlFor={`${id}-name`}>Application name</label><input data-initial-focus id={`${id}-name`} name="name" placeholder="my-next-project" value={name} maxLength={48} onChange={e => { setName(e.target.value); setErrors(x => ({ ...x, name: '' })); }} aria-invalid={!!errors.name} aria-describedby={`${id}-name-help`} /><p id={`${id}-name-help`} className={errors.name ? 'field-error' : 'field-help'}>{errors.name || 'Lowercase letters, numbers, and hyphens.'}</p></div>
      <div className="field"><label>Framework</label><Select label="Framework" value={framework} onChange={v => setFramework(v as Framework)} name="framework" options={['Next.js', 'Node.js', 'Docker'].map(v => ({ value: v, label: v }))} /></div>
      <div className="field"><label htmlFor={`${id}-repo`}><Github size={15} />Repository <span className="muted">(optional)</span></label><input id={`${id}-repo`} name="repo" placeholder="my-workspace/my-next-project" value={repo} onChange={e => { setRepo(e.target.value); setErrors(x => ({ ...x, repo: '' })); }} aria-invalid={!!errors.repo} aria-describedby={`${id}-repo-help`} /><p id={`${id}-repo-help`} className={errors.repo ? 'field-error' : 'field-help'}>{errors.repo || 'Store a repository reference for this demo.'}</p></div>
      <div className="inline-note">This creates a local draft. Repository access and real deployments will be connected in a later build.</div>
    </form>
  </Dialog>;
}

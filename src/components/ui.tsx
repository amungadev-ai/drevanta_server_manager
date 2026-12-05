'use client';

import { useEffect, useId, useRef, useState, useLayoutEffect, type ButtonHTMLAttributes, type ReactNode, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Search, X, LoaderCircle } from 'lucide-react';

export function Button({ variant = 'secondary', size = 'default', busy, className = '', children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'default' | 'small'; busy?: boolean }) {
  return <button {...props} className={`button button--${variant} button--${size} ${className}`} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={busy ? e => e.preventDefault() : props.onClick}>{busy && <LoaderCircle size={16} className="spin" />}{children}</button>;
}
export function IconButton({ label, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button {...props} className={`icon-button ${props.className || ''}`} aria-label={label}>{children}</button>;
}
export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'success' | 'warning' | 'danger' | 'neutral' | 'info' }) {
  return <span className={`badge badge--${tone}`}>{tone === 'success' && <Check size={12} />}{children}</span>;
}
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={['Ready', 'Running', 'Active', 'Protected'].includes(status) ? 'success' : ['Building', 'Pending DNS'].includes(status) ? 'warning' : status === 'Failed' ? 'danger' : 'neutral'}>{status}</Badge>;
}
export function Card({ children, className = '', padded = true }: { children: ReactNode; className?: string; padded?: boolean }) {
  return <section className={`card ${padded ? 'card--padded' : ''} ${className}`}>{children}</section>;
}
export function PageHeading({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <div className="page-heading"><div><h1 tabIndex={-1}>{title}</h1><p>{description}</p></div>{children && <div className="heading-actions">{children}</div>}</div>;
}
export function SectionHeading({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return <div className="section-heading"><div className="section-heading-title"><h2>{title}</h2>{count !== undefined && <span className="count">{count}</span>}</div>{children}</div>;
}
export function SearchField({ value, onChange, placeholder = 'Search…', label }: { value: string; onChange: (value: string) => void; placeholder?: string; label: string }) {
  return <div className="search-field"><Search size={16} /><input data-initial-focus aria-label={label} type="search" placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} />{value && <IconButton label={`Clear ${label.toLowerCase()}`} onClick={() => onChange('')}><X size={14} /></IconButton>}</div>;
}
export function SegmentedControl({ value, onChange, options, label }: { value: string; onChange: (value: string) => void; options: { value: string; label: string; icon?: ReactNode }[]; label: string }) {
  return <div className="segmented" role="group" aria-label={label}>{options.map(option => <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.icon}{option.label}</button>)}</div>;
}
export function EmptyState({ title = 'No matches', description = 'Try another search or clear your filters.', children }: { title?: string; description?: string; children?: ReactNode }) {
  return <div className="empty-state"><div className="empty-icon"><Search size={22} /></div><h3>{title}</h3><p>{description}</p>{children}</div>;
}

export function Tabs({ items, label }: { items: { id: string; label: string; content: ReactNode }[]; label: string }) {
  const base = useId(), [selected, setSelected] = useState(0), [focused, setFocused] = useState(0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  function move(e: KeyboardEvent, index: number) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault(); const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
    setFocused(next); refs.current[next]?.focus();
  }
  return <div className="tabs-layout"><div className="tabs" role="tablist" aria-label={label}>{items.map((item, i) => <button key={item.id} ref={el => { refs.current[i] = el; }} id={`${base}-tab-${item.id}`} role="tab" aria-selected={selected === i} aria-controls={`${base}-panel-${item.id}`} tabIndex={focused === i ? 0 : -1} onKeyDown={e => move(e, i)} onClick={() => { setSelected(i); setFocused(i); }}>{item.label}</button>)}</div>{items.map((item, i) => <div key={item.id} id={`${base}-panel-${item.id}`} role="tabpanel" aria-labelledby={`${base}-tab-${item.id}`} hidden={selected !== i} tabIndex={0}>{item.content}</div>)}</div>;
}

export function Dialog({ open, onClose, title, description, children, footer, danger = false }: { open: boolean; onClose: () => void; title: string; description?: string; children?: ReactNode; footer?: ReactNode; danger?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), titleId = useId(), descriptionId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    const trigger = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    dialog.showModal(); document.body.style.overflow = 'hidden';
    const initial = dialog.querySelector<HTMLElement>('[data-initial-focus]'); initial?.focus();
    return () => { dialog.close(); document.body.style.overflow = overflow; trigger?.focus(); };
  }, [open]);
  return <dialog ref={ref} className={`dialog ${danger ? 'dialog--confirm' : ''}`} role={danger ? 'alertdialog' : undefined} aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined} onCancel={e => { e.preventDefault(); onClose(); }}>
    <div className="dialog-header"><div><h2 id={titleId}>{title}</h2>{description && <p id={descriptionId}>{description}</p>}</div><IconButton label="Close dialog" onClick={onClose}><X size={18} /></IconButton></div>
    {children && <div className="dialog-body">{children}</div>}{footer && <div className="dialog-footer">{footer}</div>}
  </dialog>;
}

type Option = { value: string; label: string; disabled?: boolean };
export function Select({ label, value, options, onChange, name, compact = false }: { label: string; value: string; options: Option[]; onChange: (value: string) => void; name?: string; compact?: boolean }) {
  const id = useId(), ref = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [active, setActive] = useState(0), [position, setPosition] = useState<React.CSSProperties>({});
  const buffer = useRef({ text: '', time: 0 });
  const selectedIndex = Math.max(0, options.findIndex(o => o.value === value));
  function show() { setActive(selectedIndex); setOpen(true); }
  function commit(index: number) { if (!options[index]?.disabled) onChange(options[index].value); setOpen(false); }
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const r = trigger.current!.getBoundingClientRect(), desiredHeight = Math.min(256, options.length * 40 + 10), below = window.innerHeight - r.bottom - 12, above = r.top - 12;
      const width = Math.min(Math.max(r.width, 200), window.innerWidth - 16);
      setPosition({ position: 'fixed', width, left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)), maxHeight: Math.min(256, Math.max(below, above)), ...(below < desiredHeight && above > below ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }) });
    }
    place(); window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    function outside(e: PointerEvent) { if (!ref.current?.contains(e.target as Node)) setOpen(false); }
    document.addEventListener('pointerdown', outside);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); document.removeEventListener('pointerdown', outside); };
  }, [open, options.length]);
  useEffect(() => { if (open) listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active, open]);
  function keydown(e: KeyboardEvent<HTMLButtonElement>) {
    const enabled = options.map((o, i) => o.disabled ? -1 : i).filter(i => i >= 0);
    const pos = Math.max(0, enabled.indexOf(active));
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(e.key)) {
      e.preventDefault();
      if (!open) { show(); if (!['Home', 'End'].includes(e.key)) return; }
      if (e.altKey && e.key === 'ArrowUp') { commit(active); return; }
      const target = e.key === 'Home' ? 0 : e.key === 'End' ? enabled.length - 1 : Math.min(enabled.length - 1, Math.max(0, pos + (e.key === 'PageDown' ? 10 : e.key === 'PageUp' ? -10 : e.key === 'ArrowDown' ? 1 : -1)));
      setActive(enabled[target] ?? 0);
    } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (open) commit(active); else show(); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    else if (e.key === 'Tab' && open) commit(active);
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      e.preventDefault(); const now = Date.now(); let text = now - buffer.current.time < 500 ? buffer.current.text + e.key : e.key;
      buffer.current = { text, time: now }; if ([...text].every(c => c === text[0])) text = text[0];
      if (!open) show(); const match = [...enabled.slice(pos + 1), ...enabled.slice(0, pos + 1)].find(i => options[i].label.toLowerCase().startsWith(text.toLowerCase())); if (match !== undefined) setActive(match);
    }
  }
  return <div className={`select ${compact ? 'select--compact' : ''}`} ref={ref}>
    {name && <select name={name} value={value} onChange={e => onChange(e.target.value)} hidden aria-hidden="true" tabIndex={-1}>{options.map(o => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}</select>}
    <button ref={trigger} type="button" className="select-trigger" role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={`${id}-list`} aria-activedescendant={open ? `${id}-${active}` : undefined} onKeyDown={keydown} onClick={() => open ? setOpen(false) : show()} onBlur={e => { if (!ref.current?.contains(e.relatedTarget)) setOpen(false); }}><span>{options[selectedIndex]?.label}</span><ChevronDown size={15} /></button>
    {open && <div ref={listRef} className="select-list" role="listbox" aria-label={label} id={`${id}-list`} style={position}>{options.map((o, i) => <div key={o.value} data-index={i} id={`${id}-${i}`} role="option" aria-selected={o.value === value} aria-disabled={o.disabled || undefined} className={`select-option ${active === i ? 'is-active' : ''}`} onPointerMove={() => !o.disabled && setActive(i)} onPointerDown={e => e.preventDefault()} onClick={() => !o.disabled && commit(i)}><span>{o.label}</span>{o.value === value && <Check size={16} />}</div>)}</div>}
  </div>;
}

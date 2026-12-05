'use client';

import { Cpu, MemoryStick, HardDrive, TrendingUp } from 'lucide-react';
import { Card } from './ui';

const metrics = [
  { label: 'CPU usage', value: '12', unit: '%', capacity: '4 vCPU', detail: 'Plenty of room to build', icon: Cpu, points: '0,29 8,29 16,23 24,25 32,21 40,23 48,15 56,19 64,12 72,15 80,9 88,12 100,6' },
  { label: 'Memory', value: '1.2', unit: 'GB', capacity: '6 GiB total', detail: '20% of available memory', icon: MemoryStick, points: '0,30 8,28 16,30 24,24 32,25 40,19 48,21 56,16 64,18 72,12 80,14 90,7 100,9' },
  { label: 'Storage', value: '18', unit: 'GB', capacity: '100 GB total', detail: '82 GB available', icon: HardDrive, points: '0,31 10,31 20,26 30,26 40,22 50,23 60,18 70,18 80,13 90,13 100,10' },
];
export function Sparkline({ points }: { points: string }) { return <svg className="sparkline" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><polygon points={`0,40 ${points} 100,40`} fill="currentColor" opacity=".07" /><polyline points={points} stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
export function MetricCards() {
  return <div className="metrics-grid">{metrics.map(m => <Card key={m.label} padded={false} className="metric-card"><div className="metric-heading"><span><m.icon size={16} />{m.label}</span><span className="metric-capacity">{m.capacity}</span></div><div className="metric-body"><strong>{m.value}<span>{m.unit}</span></strong><Sparkline points={m.points} /></div><p className="metric-foot">{m.label === 'CPU usage' && <TrendingUp size={13} />}{m.detail}</p></Card>)}</div>;
}

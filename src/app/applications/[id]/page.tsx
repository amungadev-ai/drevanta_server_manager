import { initialApps } from '@/lib/demo-data';
import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export function generateStaticParams() { return initialApps.map(a => ({ id: a.id })); }
export const dynamicParams=false;
export default async function Page({ params }: { params: Promise<{ id:string }> }) { const {id}=await params;return <UnifiedWorkspace initialRoute={'applications/'+id}><UnifiedShell /></UnifiedWorkspace>; }

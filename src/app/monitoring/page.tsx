import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Monitoring' };
export default function Page() { return <UnifiedWorkspace initialRoute="monitoring"><UnifiedShell /></UnifiedWorkspace>; }

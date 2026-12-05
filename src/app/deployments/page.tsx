import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Deployments' };
export default function Page() { return <UnifiedWorkspace initialRoute="deployments"><UnifiedShell /></UnifiedWorkspace>; }

import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Storage' };
export default function Page() { return <UnifiedWorkspace initialRoute="storage"><UnifiedShell /></UnifiedWorkspace>; }

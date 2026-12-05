import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Applications' };
export default function Page() { return <UnifiedWorkspace initialRoute="applications"><UnifiedShell /></UnifiedWorkspace>; }

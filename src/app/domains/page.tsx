import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Domains' };
export default function Page() { return <UnifiedWorkspace initialRoute="domains"><UnifiedShell /></UnifiedWorkspace>; }

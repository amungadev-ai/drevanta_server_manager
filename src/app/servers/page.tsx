import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Servers' };
export default function Page() { return <UnifiedWorkspace initialRoute="servers"><UnifiedShell /></UnifiedWorkspace>; }

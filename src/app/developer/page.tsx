import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Developer' };
export default function Page() { return <UnifiedWorkspace initialRoute="developer"><UnifiedShell /></UnifiedWorkspace>; }

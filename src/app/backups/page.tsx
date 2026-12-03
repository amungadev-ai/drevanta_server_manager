import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Backups' };
export default function Page() { return <UnifiedWorkspace initialRoute="backups"><UnifiedShell /></UnifiedWorkspace>; }

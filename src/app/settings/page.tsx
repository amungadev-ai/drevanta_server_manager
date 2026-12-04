import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Settings' };
export default function Page() { return <UnifiedWorkspace initialRoute="settings"><UnifiedShell /></UnifiedWorkspace>; }

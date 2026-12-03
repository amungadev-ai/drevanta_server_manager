import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Databases' };
export default function Page() { return <UnifiedWorkspace initialRoute="databases"><UnifiedShell /></UnifiedWorkspace>; }

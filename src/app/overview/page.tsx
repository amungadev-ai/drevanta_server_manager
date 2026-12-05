import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Overview' };
export default function Page() { return <UnifiedWorkspace initialRoute="overview"><UnifiedShell /></UnifiedWorkspace>; }

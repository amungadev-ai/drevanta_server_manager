import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Websites' };
export default function Page() { return <UnifiedWorkspace initialRoute="websites"><UnifiedShell /></UnifiedWorkspace>; }

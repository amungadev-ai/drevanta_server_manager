import { UnifiedShell } from '@/components/unified-shell';
import { UnifiedWorkspace } from '@/components/unified-workspace';
export const metadata = { title: 'Services' };
export default function Page() { return <UnifiedWorkspace initialRoute="services"><UnifiedShell /></UnifiedWorkspace>; }

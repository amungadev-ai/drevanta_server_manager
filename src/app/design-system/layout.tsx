import { WorkspaceProvider } from '@/components/workspace-provider';
import { AppShell } from '@/components/app-shell';
import '@/styles/fonts.css';
import '@/styles/tokens.css';
import '../globals.css';

export default function DesignSystemLayout({children}:{children:React.ReactNode}) { return <WorkspaceProvider><AppShell>{children}</AppShell></WorkspaceProvider>; }

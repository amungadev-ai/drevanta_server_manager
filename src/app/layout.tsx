import type { Metadata } from 'next';
import unified from '@/generated/unified-manifest.json';

export const metadata: Metadata = {
  title: { default: unified.documentTitle, template: '%s · Drevanta' },
  icons: { icon: unified.iconHref },
  description: 'Your infrastructure, clearly managed. A component-based Drevanta workspace.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" suppressHydrationWarning><body suppressHydrationWarning>{children}</body></html>;
}

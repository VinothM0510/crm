import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = { title: 'Website CRM', description: 'Leads, customers and deals from every website form' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

// Apply the saved theme before first paint to avoid a flash.
const themeScript = `try{var t=localStorage.getItem('crm.theme');if(t==='dark')document.documentElement.dataset.theme='dark'}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-accent focus:px-3 focus:py-2 focus:text-accent-fg">Skip to content</a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}

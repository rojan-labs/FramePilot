import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import './globals.css';
import { site, SITE_URL } from '@/lib/site';
import { softwareApplicationJsonLd } from '@/lib/seo';
import { getPlans } from '@/lib/pricing';
import { THEME_BOOT_SCRIPT } from '@/lib/theme';
import { JsonLd } from '@/components/JsonLd';
import { Nav } from '@/components/Nav';
import { Footer } from '@/components/Footer';
import { WaxFilter } from '@/components/hand/Marks';

const bricolage = localFont({
  src: '../fonts/BricolageGrotesque-Variable.woff2',
  variable: '--font-bricolage',
  weight: '200 800',
  display: 'swap',
});

/* The grease pencil. One weight, used only for margin notes. */
const hand = localFont({
  src: '../fonts/CoveredByYourGrace-Regular.woff2',
  variable: '--font-hand-face',
  weight: '400',
  display: 'swap',
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${site.name} · ${site.tagline}`,
    template: `%s · ${site.name}`,
  },
  description: site.description,
  applicationName: site.name,
  manifest: '/site.webmanifest',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/icon.svg', type: 'image/svg+xml' },
    ],
    apple: '/apple-touch-icon.png',
  },
  openGraph: {
    type: 'website',
    siteName: site.name,
    url: SITE_URL,
    locale: site.locale,
    images: [{ url: site.ogImage, width: 1200, height: 630, alt: site.name }],
  },
  twitter: { card: 'summary_large_image', site: site.twitter, creator: site.twitter },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fbfaf7' },
    { media: '(prefers-color-scheme: dark)', color: '#121110' },
  ],
  colorScheme: 'light dark',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const pro = getPlans().find((plan) => plan.id === 'pro');

  return (
    <html
      lang="en"
      /* The boot script stamps `data-theme` before React hydrates. */
      suppressHydrationWarning
      className={`${GeistSans.variable} ${GeistMono.variable} ${bricolage.variable} ${hand.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        {/*
          Without JavaScript, framer-motion's server-rendered `initial` styles
          would leave reveals hidden forever. Force them open.
        */}
        <noscript>
          <style>{'[data-reveal]{opacity:1!important;transform:none!important;filter:none!important}'}</style>
        </noscript>
      </head>
      <body className="min-h-screen bg-canvas text-fg antialiased">
        <JsonLd data={softwareApplicationJsonLd(pro?.price ?? undefined)} />
        <WaxFilter />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-fg focus:px-4 focus:py-2 focus:text-[13px] focus:font-medium focus:text-canvas"
        >
          Skip to content
        </a>
        <Nav />
        <main id="main" className="overflow-x-clip">{children}</main>
        <Footer />
      </body>
    </html>
  );
}

import Link from 'next/link';
import { FOOTER_SECTIONS, site } from '@/lib/site';
import { LogoMark } from './Logo';
import { Note } from './hand/Marks';

function isExternal(href: string) {
  return /^(https?:|mailto:)/.test(href);
}

export function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t border-line">
      <div className="container-x">
        <div className="flex flex-col gap-12 py-14 lg:flex-row lg:justify-between lg:py-16">
          <div>
            <Link href="/" className="inline-flex items-center gap-2.5 text-fg" aria-label={`${site.name} home`}>
              <LogoMark />
              <span className="font-display text-[18px] font-semibold tracking-[-0.035em]">{site.name}</span>
            </Link>
            <p className="mt-4 max-w-[240px] text-[13.5px] leading-6 text-fg-tertiary">
              A desktop video editor with an agent on the timeline.
            </p>
            <Note className="mt-7 text-[26px]" rotate={-4}>
              that&rsquo;s a wrap.
            </Note>
          </div>

          <div className="flex flex-wrap gap-x-16 gap-y-10">
            {FOOTER_SECTIONS.map((section) => (
              <nav key={section.title} aria-label={section.title}>
                <h2 className="label">{section.title}</h2>
                <ul className="mt-4 space-y-2.5">
                  {section.links.map((link) => (
                    <li key={link.href}>
                      {isExternal(link.href) ? (
                        <a
                          href={link.href}
                          target={link.href.startsWith('mailto:') ? undefined : '_blank'}
                          rel="noopener noreferrer"
                          className="text-[13.5px] text-fg-secondary transition-colors hover:text-fg"
                        >
                          {link.label}
                        </a>
                      ) : (
                        <Link href={link.href} className="text-[13.5px] text-fg-secondary transition-colors hover:text-fg">
                          {link.label}
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-line py-5">
          <p className="label">
            © {year} {site.name}
          </p>
          <p className="label">Runs on your machine</p>
        </div>
      </div>
    </footer>
  );
}

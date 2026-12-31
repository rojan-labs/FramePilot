import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { ReleaseNotesMarkdown } from './ReleaseNotesMarkdown.js';

const show = (text: string): HTMLElement =>
  render(<ReleaseNotesMarkdown text={text} labelAs="h4" />).container;

describe('ReleaseNotesMarkdown', () => {
  it('draws paragraphs, bullets, bold, italic and code', () => {
    const html = show(
      'One\ntwo.\n\n- **Lead.** Rest *it* _al_\n  wrapped `code`\n* Next',
    ).innerHTML;
    expect(html).toContain('<p>One\ntwo.</p>');
    expect(html).toContain('<strong>Lead.</strong> Rest <em>it</em> <em>al</em>');
    expect(html).toContain('<code>code</code>');
  });

  it('turns every heading, and a bold line of its own, into the same quiet label', () => {
    const labels = show('# A\n\n### B\n\n**C**\n\nText **not a label**.').querySelectorAll('h4');
    expect([...labels].map((label) => label.textContent)).toEqual(['A', 'B', 'C']);
  });

  it.each([
    ['[the page](https://example.test/x)', 'the page'],
    ['[run](javascript:alert(1))', 'run'],
    ['<https://example.test>', 'https://example.test'],
  ])('keeps only the words of %s', (text, words) => {
    const notes = show(`See ${text} now`);
    expect(notes.querySelector('a, [href]')).toBeNull();
    expect(notes.textContent).toBe(`See ${words} now`);
  });

  it('shows HTML as text and loads nothing', () => {
    const notes = show(
      'Hi <img src=x onerror="alert(1)">\n\n<script>alert(2)</script>\n\n![pic](https://example.test/p.png)',
    );
    expect(notes.querySelector('script, img, [onerror], [src]')).toBeNull();
    expect(notes.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(notes.textContent).toContain('<script>alert(2)</script>');
  });
});

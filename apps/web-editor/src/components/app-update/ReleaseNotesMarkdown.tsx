/**
 * Release notes as React elements: paragraphs, bullets, quiet headings, bold, italic and code.
 *
 * The text comes from the network, so nothing in it can act. HTML is shown as the text it is,
 * links keep only their words, images are dropped, and any other element is unwrapped.
 */
import type { JSX, ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';

const ALLOWED_ELEMENTS = 'p ul ol li strong em code h1 h2 h3 h4 h5 h6'.split(' ');

type LabelTag = 'h4' | 'h6';

function componentsFor(Label: LabelTag): Components {
  const label = ({ children }: { readonly children?: ReactNode }): JSX.Element => (
    <Label>{children}</Label>
  );
  return {
    h1: label,
    h2: label,
    h3: label,
    h4: label,
    h5: label,
    h6: label,
    // Our notes title their sections with a bold line of its own.
    p: ({ node, children }) => {
      const only = node?.children.length === 1 ? node.children[0] : undefined;
      const isLabel = only?.type === 'element' && only.tagName === 'strong';
      return isLabel ? <Label>{children}</Label> : <p>{children}</p>;
    },
  };
}

/** Fixed objects: a new one per render would remount every element of the notes. */
const COMPONENTS: Record<LabelTag, Components> = {
  h4: componentsFor('h4'),
  h6: componentsFor('h6'),
};

export interface ReleaseNotesMarkdownProps {
  readonly text: string;
  /** The heading level that fits under the surface's own "What's new". */
  readonly labelAs: LabelTag;
}

export function ReleaseNotesMarkdown({ text, labelAs }: ReleaseNotesMarkdownProps): JSX.Element {
  return (
    <ReactMarkdown
      allowedElements={ALLOWED_ELEMENTS}
      unwrapDisallowed
      components={COMPONENTS[labelAs]}
    >
      {text}
    </ReactMarkdown>
  );
}

'use client';

import { forwardRef, memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CopyButton } from './CopyButton';

interface CodeBlock {
  host: HTMLElement;
  text: string;
}

/*
 * The HTML lives in its own memoised element. Prose re-renders when the copy keys arrive, and a
 * re-render of an element with dangerouslySetInnerHTML can rewrite its children, which would throw
 * away the wrapped blocks and orphan the keys.
 */
const Html = memo(
  forwardRef<HTMLDivElement, { html: string; className: string }>(function Html(
    { html, className },
    ref,
  ) {
    return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
  }),
);

/**
 * Rendered markdown. Each code block gets a copy key in its corner. The markdown arrives as HTML,
 * so the blocks are found after mount and the keys are portalled in; before hydration (or without
 * JS) the page reads exactly as it did.
 */
export function Prose({ html, className = '' }: { html: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [blocks, setBlocks] = useState<CodeBlock[]>([]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;

    const found = Array.from(root.querySelectorAll('pre')).map((pre) => {
      // A wrapper, not the <pre> itself, holds the key: the <pre> scrolls sideways and would
      // carry an absolutely placed key along with its text.
      const wrapper = document.createElement('div');
      wrapper.className = 'code-block';
      pre.before(wrapper);
      wrapper.append(pre);
      const host = document.createElement('div');
      host.className = 'code-block-copy';
      wrapper.append(host);
      return { host, text: (pre.textContent ?? '').replace(/\n$/, '') };
    });
    setBlocks(found);

    return () => {
      for (const { host } of found) {
        const wrapper = host.parentElement;
        const pre = wrapper?.querySelector('pre');
        if (wrapper && pre) wrapper.before(pre);
        wrapper?.remove();
      }
      setBlocks([]);
    };
  }, [html]);

  return (
    <>
      <Html ref={ref} html={html} className={`prose-fp ${className}`} />
      {blocks.map((block, index) =>
        createPortal(
          <CopyButton
            text={block.text}
            label="Copy code"
            className="size-8 rounded-[7px] text-white/55 transition-colors duration-150 hover:bg-white/10 hover:text-white"
          />,
          block.host,
          index,
        ),
      )}
    </>
  );
}

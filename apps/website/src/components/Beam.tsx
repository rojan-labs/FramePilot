'use client';

import { BorderBeam, type BorderBeamProps } from 'border-beam';
import { useReducedMotion } from 'framer-motion';
import { useSiteTheme } from '@/lib/useSiteTheme';

/**
 * The site's border beam: the sunset palette with its hue shift held still, because orange is the
 * brand's one accent and the drifting hue reads as a yellow-green smudge on the paper background.
 * Tuned to the theme the site is showing. The travelling types ignore reduced motion on their own, so the
 * beam is switched off for anyone who asked for less motion.
 */
export function Beam({ active = true, colorVariant = 'sunset', ...props }: BorderBeamProps) {
  const theme = useSiteTheme();
  const reduceMotion = useReducedMotion();
  return (
    <BorderBeam
      staticColors
      {...props}
      colorVariant={colorVariant}
      theme={theme}
      active={active && !reduceMotion}
    />
  );
}

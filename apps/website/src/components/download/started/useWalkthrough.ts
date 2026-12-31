'use client';

import { useCallback, useEffect, useState, type RefObject } from 'react';
import { firstBeatOf, nextBeat, stillBeatOf, type Beat, type StepIndex } from '@/lib/walkthrough';
import { usePrefersReducedMotion } from '@/lib/usePrefersReducedMotion';

/** Whether anyone can see the walkthrough: the tab is in front and the stage is on screen. */
function useWatched(stage: RefObject<HTMLElement | null>): boolean {
  const [onScreen, setOnScreen] = useState(false);
  const [tabVisible, setTabVisible] = useState(true);

  useEffect(() => {
    if (!stage.current) return;
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0.2 });
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [stage]);

  useEffect(() => {
    const update = () => setTabVisible(document.visibilityState === 'visible');
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  return onScreen && tabVisible;
}

/**
 * Plays a walkthrough: one timer per beat, looping, stopped while nobody can see it. With reduced
 * motion there is no timer at all, and each step shows its one still.
 *
 * @param held - A beat to stand on (development screenshots), by id
 */
export function useWalkthrough(beats: readonly Beat[], stage: RefObject<HTMLElement | null>, held: string | null) {
  // Starts on the first step's still, which is also what the server renders.
  const [index, setIndex] = useState(() => stillBeatOf(beats, 0));
  const reducedMotion = usePrefersReducedMotion();
  const watched = useWatched(stage);
  const heldIndex = held ? beats.findIndex((beat) => beat.id === held) : -1;
  const beat = beats[index];
  const playing = watched && !reducedMotion && heldIndex < 0;

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => setIndex((current) => nextBeat(beats, current)), beat.ms);
    return () => clearTimeout(timer);
  }, [playing, beats, beat]);

  const showStep = useCallback(
    (step: StepIndex) => setIndex(reducedMotion ? stillBeatOf(beats, step) : firstBeatOf(beats, step)),
    [beats, reducedMotion],
  );

  if (heldIndex >= 0) return { beat: beats[heldIndex], showStep };
  // Motion switched off mid-loop: stand on the current step's still.
  return { beat: reducedMotion ? beats[stillBeatOf(beats, beat.step)] : beat, showStep };
}

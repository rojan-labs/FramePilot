import type { JSX } from 'react';
import { useAppUpdate } from '../../editor/useAppUpdate.js';
import { Toasts } from '../Toasts.js';

/**
 * The toast stack on the home screen, where the editor's own is not mounted. An update's
 * outcome is known as the app starts, before any project is open.
 */
export function HomeUpdateToasts(): JSX.Element | null {
  return useAppUpdate() === null ? null : <Toasts />;
}

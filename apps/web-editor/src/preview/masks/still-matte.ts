/**
 * Where a photo's background removal lives in source time.
 *
 * A still's matte is one frame, made from the photo itself, and holds for every moment of the
 * clip: the monitor reads it at one source frame, and every flag, approval, lock and click on it
 * sits at that frame's time. The host makes the artifact the same way (frame 0, whatever range
 * was asked for), and so does the export.
 */

/** The source frame a photo's matte is read at. */
export const STILL_MATTE_SOURCE_FRAME = 0;

/** That frame's source time. */
export const STILL_MATTE_SOURCE_SECONDS = 0;

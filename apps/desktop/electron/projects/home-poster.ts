/**
 * The home screen's poster maker: a small JPEG from a project's first thumbnail.
 *
 * Kept apart from `project-list-io.ts` so that module stays free of `electron` and testable
 * under plain Node; main passes this in as its {@link PosterMaker}.
 */
import { nativeImage } from 'electron';
import { createLogger } from '@framepilot/shared-types';
import type { PosterMaker } from './project-list-io.js';

const log = createLogger('desktop:home-poster');

/** JPEG quality for a poster seen at a couple of hundred pixels wide. */
const POSTER_JPEG_QUALITY = 78;

/** Platforms whose shell can thumbnail a file asynchronously (Quick Look, Windows Shell). */
const SHELL_THUMBNAIL_PLATFORMS = new Set<NodeJS.Platform>(['darwin', 'win32']);

/**
 * Make a poster at most `width` pixels on its longer side.
 *
 * Prefers the OS thumbnailer: it is asynchronous and decodes at the size asked, where
 * `createFromPath` decodes the whole frame (a 4K PNG) synchronously on the main process.
 * That synchronous path is the fallback on Linux, paid once per poster since posters are
 * cached on disk.
 */
export const makeHomePoster: PosterMaker = async (sourcePath, width) => {
  if (SHELL_THUMBNAIL_PLATFORMS.has(process.platform)) {
    try {
      const thumbnail = await nativeImage.createThumbnailFromPath(sourcePath, {
        width,
        height: width,
      });
      if (!thumbnail.isEmpty()) return thumbnail.toJPEG(POSTER_JPEG_QUALITY);
    } catch (error) {
      log.debug('shell thumbnail failed; decoding the frame instead', {
        sourcePath,
        error: String(error),
      });
    }
  }
  const image = nativeImage.createFromPath(sourcePath);
  if (image.isEmpty()) return null;
  const { width: sourceWidth, height: sourceHeight } = image.getSize();
  const scale = Math.min(1, width / Math.max(sourceWidth, sourceHeight));
  const poster =
    scale < 1 ? image.resize({ width: Math.round(sourceWidth * scale), quality: 'good' }) : image;
  return poster.toJPEG(POSTER_JPEG_QUALITY);
};

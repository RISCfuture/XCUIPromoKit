import { access, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Creative } from '../storyboard/schema.ts';

/** The placements App Store Connect files creative assets under. */
const placementTypes = {
  header: 'PRODUCT_PAGE_HEADER_ASSET',
  search: 'APP_STORE_SEARCH_RESULTS_ASSET',
} as const;

/**
 * The placement group App Store Connect's reference data gives both placements: one group, holding
 * one asset per localization.
 */
export const placementGroup = 'DEFAULT_PROFILE';

/**
 * Lists, beside the locale folders, every placement an image fills, exactly as deliver's
 * `creative_assets` option takes it in fastlane 2.243.0, so a Fastfile can pass it as is.
 */
export const placementsFileName = 'creative_assets.json';

/**
 * Lists every placement a video fills, in the shape fastlane PR #30457 adds to `creative_assets`.
 * fastlane 2.243.0 refuses videos, so they are kept apart from the images.
 */
export const videoPlacementsFileName = 'creative_videos.json';

type Slot = keyof typeof placementTypes;

/**
 * One entry of creative_assets.json, with exactly the keys deliver accepts and `path` absolute,
 * since deliver looks for it from whatever folder fastlane runs in.
 */
export type Placement = {
  locale: string;
  path: string;
  placement_type: (typeof placementTypes)[Slot];
  placement_group: typeof placementGroup;
};

/**
 * One entry of creative_videos.json: a video carries its poster's time code when the storyboard
 * names a poster; otherwise Apple picks the frame.
 */
export type VideoPlacement = Placement & { preview_frame_time_code?: string };

/** A creative's file name in its locale folder, from the configured pattern: a video is an MP4. */
export function creativeFileName(creative: Creative, pattern: string): string {
  const fields: Record<string, string> = {
    slot: creative.slot,
    id: creative.id,
    width: String(creative.size.width),
    height: String(creative.size.height),
  };
  const name = pattern.replace(/\{(\w+)\}/g, (_, field: string) => fields[field] ?? '');
  return `${name}.${creative.footage ? 'mp4' : creative.format}`;
}

/**
 * The placements each creative fills, for deliver, with each path absolute inside `directory`, the
 * root of the creative output: the images' and, apart, the videos'. A universal asset also fills
 * search unless it says not. `posters` maps a video's path, relative to `directory`, to its
 * poster's time code.
 */
export function placements(
  creatives: readonly Creative[],
  locales: readonly string[],
  pattern: string,
  directory: string,
  posters: ReadonlyMap<string, string> = new Map()
): { images: Placement[]; videos: VideoPlacement[] } {
  const entries = (kind: readonly Creative[]): VideoPlacement[] =>
    locales.flatMap((locale) =>
      kind.flatMap((creative) => {
        const file = path.posix.join(locale, creativeFileName(creative, pattern));
        const poster = creative.footage ? posters.get(file) : undefined;
        return placementsOf(creative).map((placement) => ({
          locale,
          path: path.join(directory, file),
          placement_type: placementTypes[placement],
          placement_group: placementGroup,
          ...(poster && { preview_frame_time_code: poster }),
        }));
      })
    );
  return {
    images: entries(creatives.filter(({ footage }) => !footage)),
    videos: entries(creatives.filter(({ footage }) => footage)),
  };
}

/**
 * Each placement more than one creative fills, with the ids of the images and the videos that
 * fill it. deliver refuses two entries for one locale and placement, and App Store Connect gives
 * each placement a single group.
 */
export function sharedPlacements(
  creatives: readonly Creative[]
): { placement: Slot; images: string[]; videos: string[] }[] {
  const byPlacement = Map.groupBy(
    creatives.flatMap((creative) =>
      placementsOf(creative).map((placement) => ({ placement, creative }))
    ),
    ({ placement }) => placement
  );
  return [...byPlacement]
    .filter(([, sharing]) => sharing.length > 1)
    .map(([placement, sharing]) => ({
      placement,
      images: sharing
        .filter(({ creative }) => !creative.footage)
        .map(({ creative }) => creative.id),
      videos: sharing.filter(({ creative }) => creative.footage).map(({ creative }) => creative.id),
    }));
}

/**
 * Why creatives can't share a placement in the listings, or undefined if they can: two images, or
 * two videos, would be one target twice, which deliver refuses.
 */
export function sharedPlacementProblem({
  placement,
  images,
  videos,
}: {
  placement: Slot;
  images: readonly string[];
  videos: readonly string[];
}): string | undefined {
  const quoted = (ids: readonly string[]) => ids.map((id) => `“${id}”`).join(', ');
  if (images.length > 1)
    return `${quoted(images)} are all ${placement} images; deliver takes one per locale, so keep one`;
  if (videos.length > 1)
    return `${quoted(videos)} are all ${placement} videos; deliver takes one per locale, so keep one`;
  return undefined;
}

/** The placements a creative fills: a universal asset fills search too, unless it says not. */
export function placementsOf({ slot, search }: Creative): (keyof typeof placementTypes)[] {
  if (slot !== 'universal') return [slot];
  return search ? ['header', 'search'] : ['header'];
}

/**
 * The folder, in each locale folder of deliver's metadata, that its `discover_creative_assets`
 * reads (fastlane PR #30829).
 */
export const discoveryFolder = 'creative_assets';

/** The name, before the extension, deliver's discovery gives each placement's image. */
const discoveryNames = { header: 'header', search: 'search_results' } as const;

/**
 * The files deliver's discovery reads, one for each placement an image fills: a universal image
 * becomes both the header and the search-results image. Discovery reads no videos, so they are
 * left out.
 */
export function discoveredFiles(
  creatives: readonly Creative[]
): { creative: Creative; file: string }[] {
  return creatives
    .filter(({ footage }) => !footage)
    .flatMap((creative) =>
      placementsOf(creative).map((placement) => ({
        creative,
        file: `${discoveryNames[placement]}.${creative.format}`,
      }))
    );
}

/** Writes creative_assets.json and creative_videos.json into `directory`, the root of the creative output. */
export async function writePlacements(
  directory: string,
  { images, videos }: { images: Placement[]; videos: VideoPlacement[] }
) {
  await writeFile(path.join(directory, placementsFileName), `${JSON.stringify(images, null, 2)}\n`);
  await writeFile(
    path.join(directory, videoPlacementsFileName),
    `${JSON.stringify(videos, null, 2)}\n`
  );
}

/**
 * Empties an earlier creative_assets.json and creative_videos.json in `directory`, so deliver
 * uploads nothing a storyboard no longer asks for. Writes none where there was none.
 */
export async function clearPlacements(directory: string) {
  const exists = await access(path.join(directory, placementsFileName)).then(
    () => true,
    () => false
  );
  if (exists) await writePlacements(directory, { images: [], videos: [] });
}

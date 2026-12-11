import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPlacements,
  creativeFileName,
  placements,
  placementsFileName,
  videoPlacementsFileName,
  writePlacements,
} from '../src/render/placements.ts';
import { Creative } from '../src/storyboard/schema.ts';

const requiredKeys = ['locale', 'path', 'placement_type', 'placement_group'];
const placementTypes = ['PRODUCT_PAGE_HEADER_ASSET', 'APP_STORE_SEARCH_RESULTS_ASSET'];

const isFile = (file: string) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * deliver's `UploadCreativeAssets.validate` as fastlane 2.243.0 ships it, line for line; with
 * `videos`, as fastlane PR #30457 extends it. Paths resolve against `cwd`, as Ruby's File.file?
 * resolves them against fastlane's working directory.
 */
function validate(entries: unknown, cwd: string, { videos = false } = {}) {
  const images = ['.png', '.jpg', '.jpeg'];
  const movies = ['.mp4', '.m4v', '.mov'];
  const optionalKeys = videos ? ['preview_frame_time_code'] : [];
  const targets = new Set<string>();
  for (const entry of entries as Record<string, unknown>[]) {
    if (typeof entry !== 'object' || Array.isArray(entry))
      throw new Error('Each creative_assets entry must be a Hash');
    const unknown = Object.keys(entry).filter(
      (key) => !requiredKeys.includes(key) && !optionalKeys.includes(key)
    );
    if (unknown.length > 0) throw new Error(`Unknown creative_assets keys: ${unknown.join(', ')}`);
    for (const key of requiredKeys) {
      const value = entry[key];
      if (typeof value !== 'string' || value.trim() === '')
        throw new Error(`creative_assets requires a nonempty ${key}`);
    }
    const { locale, placement_type, placement_group } = entry as {
      locale: string;
      placement_type: string;
      placement_group: string;
    };
    const file = entry.path as string;
    if (!placementTypes.includes(placement_type))
      throw new Error(`Unsupported creative asset placement_type: ${placement_type}`);
    if (!isFile(path.resolve(cwd, file)))
      throw new Error(`Could not find creative asset '${file}'`);
    const extension = path.extname(file).toLowerCase();
    if (![...images, ...(videos ? movies : [])].includes(extension))
      throw new Error('Creative assets currently support PNG or JPEG images');
    if ('preview_frame_time_code' in entry && !movies.includes(extension))
      throw new Error('preview_frame_time_code is only supported for videos');
    const target = [locale, placement_type, placement_group].join(' / ');
    if (targets.has(target)) throw new Error(`Duplicate creative asset target: ${target}`);
    targets.add(target);
  }
}

const parse = (fields: Record<string, unknown>) =>
  Creative.parse({ template: 't.html', device: 'X', ...fields });
const creatives = [
  parse({ id: 'wide', slot: 'universal', size: '5244x2950', search: false }),
  parse({
    id: 'moving',
    slot: 'search',
    size: '3000x2000',
    footage: { take: 'loop', scenes: [{ scene: 'opening' }] },
  }),
];
const locales = ['en-US', 'de-DE'];

let directory: string, elsewhere: string;

const listing = async (name: string): Promise<unknown> =>
  JSON.parse(await readFile(path.join(directory, name), 'utf8'));

beforeEach(async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'promokit deliver-'));
  directory = path.join(root, 'fastlane', 'creative_assets');
  elsewhere = path.join(root, 'somewhere else');
  for (const locale of locales) {
    await mkdir(path.join(directory, locale), { recursive: true });
    for (const creative of creatives)
      await writeFile(path.join(directory, locale, creativeFileName(creative, '{id}')), '');
  }
  const posters = new Map([['en-US/moving.mp4', '00:00:02:15']]);
  await writePlacements(directory, placements(creatives, locales, '{id}', directory, posters));
});

describe('creative_assets.json', () => {
  it('passes fastlane 2.243.0’s validation as written, from any working directory', async () => {
    const images = await listing(placementsFileName);
    expect(images).toHaveLength(2);
    expect(() => {
      validate(images, elsewhere);
    }).not.toThrow();
  });

  it('lists a JPG search image and a universal image in both placements, as 2.243.0 takes them', async () => {
    const stills = [
      parse({ id: 'wide', slot: 'universal', size: '5244x2950' }),
      parse({ id: 'result', slot: 'search', size: '3840x2560', format: 'jpg' }),
    ];
    for (const locale of locales) await writeFile(path.join(directory, locale, 'result.jpg'), '');
    const { images } = placements(stills.slice(0, 1), ['en-US'], '{id}', directory);
    const jpg = placements(stills.slice(1), locales, '{id}', directory).images;
    expect(images.map(({ placement_type }) => placement_type)).toEqual([
      'PRODUCT_PAGE_HEADER_ASSET',
      'APP_STORE_SEARCH_RESULTS_ASSET',
    ]);
    expect(() => {
      validate(images, elsewhere);
    }).not.toThrow();
    expect(jpg.map(({ path }) => path.endsWith('.jpg'))).toEqual([true, true]);
    expect(() => {
      validate(jpg, elsewhere);
    }).not.toThrow();
  });

  it('would fail that validation with a video in it, which is why videos are listed apart', async () => {
    const videos = (await listing(videoPlacementsFileName)) as unknown[];
    expect(() => {
      validate(videos, elsewhere);
    }).toThrow(/Unknown creative_assets keys/);
  });

  it('passes PR #30457’s validation together with the videos', async () => {
    const all = [
      ...((await listing(placementsFileName)) as unknown[]),
      ...((await listing(videoPlacementsFileName)) as unknown[]),
    ];
    expect(all).toHaveLength(4);
    expect(() => {
      validate(all, elsewhere, { videos: true });
    }).not.toThrow();
  });

  it('empties both listings when the storyboard has no creatives left', async () => {
    await clearPlacements(directory);
    expect(await listing(placementsFileName)).toEqual([]);
    expect(await listing(videoPlacementsFileName)).toEqual([]);
  });
});

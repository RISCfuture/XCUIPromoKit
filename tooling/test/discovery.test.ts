import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { Config, type Project } from '../src/config.ts';
import { discoveryDirectory, publishDiscovery, stagingDirectory } from '../src/render/render.ts';
import { Creative } from '../src/storyboard/schema.ts';

let project: Project;

const parse = (fields: Record<string, unknown>) => Creative.parse({ ...fields, device: 'X' });
const universal = parse({ id: 'wide', slot: 'universal', size: '5244x2950', template: 'a' });
const search = parse({ id: 'result', slot: 'search', size: '3840x2560', template: 'b' });

/** Puts each creative's render in the locale's staging folder, as renderCreatives leaves it. */
const stageRenders = async (locale: string, ...ids: string[]) => {
  const staging = stagingDirectory(project, 'creatives', locale);
  await mkdir(staging, { recursive: true });
  for (const id of ids) await writeFile(path.join(staging, `${id}.png`), id);
};
const discovered = async (locale: string) =>
  (await readdir(discoveryDirectory(project, locale) ?? '')).filter((f) => !f.startsWith('.'));

beforeEach(async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'promokit-'));
  const directory = path.join(root, 'promo');
  const config = Config.parse({
    app: 'Demo',
    project: 'Demo.xcodeproj',
    scheme: 'Promo',
    brand: { css: 'brand.css' },
    output: { metadata: '../fastlane/metadata' },
  });
  project = {
    config,
    directory,
    workDirectory: path.join(root, '.build', 'promo'),
    resolve: (relative) => path.resolve(directory, relative),
  };
});

describe('publishDiscovery', () => {
  it('writes a universal image as both of the files deliver discovers, in every locale', async () => {
    await stageRenders('en-US', 'wide');
    await stageRenders('de-DE', 'wide');
    await publishDiscovery(project, ['en-US', 'de-DE'], [universal]);

    expect(discoveryDirectory(project, 'en-US')).toBe(
      path.join(path.dirname(project.directory), 'fastlane/metadata/en-US/creative_assets')
    );
    for (const locale of ['en-US', 'de-DE']) {
      expect((await discovered(locale)).sort()).toEqual(['header.png', 'search_results.png']);
    }
    const header = path.join(discoveryDirectory(project, 'de-DE') ?? '', 'header.png');
    expect(await readFile(header, 'utf8')).toBe('wide');
  });

  it('removes an image no creative fills any more, and leaves other files alone', async () => {
    await stageRenders('en-US', 'wide');
    await publishDiscovery(project, ['en-US'], [universal]);
    const folder = discoveryDirectory(project, 'en-US') ?? '';
    await writeFile(path.join(folder, 'notes.txt'), 'mine');

    await stageRenders('en-US', 'result');
    await publishDiscovery(project, ['en-US'], [search]);
    expect((await discovered('en-US')).sort()).toEqual(['notes.txt', 'search_results.png']);

    await publishDiscovery(project, ['en-US'], []);
    expect(await discovered('en-US')).toEqual(['notes.txt']);
  });

  it('writes nothing when promokit.json names no metadata folder', async () => {
    const output = { ...project.config.output, metadata: undefined };
    project = { ...project, config: { ...project.config, output } };
    await stageRenders('en-US', 'wide');
    await publishDiscovery(project, ['en-US'], [universal]);

    expect(discoveryDirectory(project, 'en-US')).toBeUndefined();
    await expect(readdir(path.join(path.dirname(project.directory), 'fastlane'))).rejects.toThrow();
  });
});

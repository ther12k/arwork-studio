import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import fixtures from '../../mini-services/color-duel-studio/tests/golden-packs/manifest.json' with { type: 'json' };

type Entry = { id: string; version: string; title: string; contentHash: string; releaseHash: string; manifest: string; thumbnail: string; regionCount: number };
type Region = { id: string; paletteId: number; label: { x: number; y: number } };
type Swatch = { id: number; number: number; hex: string };
const composition = 'qa-composition';
const packFolder = (entry: Entry) => entry.manifest.replace(/artwork\.json$/, '');
const pathFor = (page: Page, id: string) => page.locator(`#region-${id}`);
const selectNumber = (page: Page, number: number) => page.locator(`#palette-color-${number}`).click();

async function catalog(page: Page) {
  const { artworks } = await (await page.request.get('/api/v1/catalog')).json();
  return artworks as Entry[];
}

async function openPack(page: Page, pack: Entry, action: 'Start Solo' | 'Start Studio' | 'Start Smart Duel' | 'Resume Studio' | 'Resume Solo' | 'View finished Solo') {
  await page.goto('/');
  await page.getByRole('button', { name: new RegExp(pack.title) }).click();
  await page.getByRole('button', { name: action, exact: true }).click();
}

async function loadPack(page: Page) {
  const entry = (await catalog(page)).find(({ id }) => id === composition)!;
  const folder = packFolder(entry);
  const [geometry, palette] = await Promise.all(['regions.json', 'palette.json'].map(async (file) => (await page.request.get(folder + file)).json()));
  return { entry, regions: geometry.regions as Region[], palette: palette as Swatch[] };
}

async function tapRegion(page: Page, region: Region, x = region.label.x, y = region.label.y) {
  const point = await page.evaluate(({ id, x, y }) => {
    const path = document.querySelector<SVGPathElement>(`#region-${id}`)!;
    const transform = path.getScreenCTM()!;
    for (const dx of [0, 9, -9, 16, -16, 5, -5]) {
      for (const dy of [0, 9, -9, 16, -16, 5, -5]) {
        const screen = new DOMPoint(x + dx, y + dy).matrixTransform(transform);
        if (document.elementFromPoint(screen.x, screen.y) === path) return { x: screen.x, y: screen.y };
      }
    }
    throw new Error(`No clickable visible path for ${id}`);
  }, { id: region.id, x, y });
  await page.mouse.click(point.x, point.y);
}

async function saved(page: Page, mode: 'solo' | 'studio') {
  return page.evaluate(({ composition, mode }) => Object.entries(localStorage)
    .filter(([key]) => key.startsWith(`color-duel:album:v2:${composition}:`) && key.endsWith(`:${mode}`))
    .map(([key, raw]) => ({ key, ...JSON.parse(raw) })) as { key: string; regionIds: string[]; customColors: Record<string, string> }[], { composition, mode });
}

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) => { throw error; });
  await page.route('**/*', (route) => {
    expect(new URL(route.request().url()).origin).toBe('http://127.0.0.1:4176');
    return route.continue();
  });
});

test('all five raw golden exports mount through the versioned Lugas catalog', async ({ page }) => {
  const entries = await catalog(page);
  expect(entries).toHaveLength(fixtures.packs.length);
  for (const fixture of fixtures.packs) {
    const entry = entries.find(({ id }) => id === fixture.artworkId)!;
    expect(entry.version).toBe(fixture.artworkVersion);
    expect(entry.manifest).toBe(`/artworks/${fixture.artworkId}/${fixture.artworkVersion}/artwork.json`);
    await openPack(page, entry, 'Start Solo');
    await expect(page.locator("path[id^='region-']")).toHaveCount(fixture.regionCount);
    await expect(page.locator('svg path[fill-rule]').first()).toBeVisible();
    expect(await page.locator('svg path').count()).toBeGreaterThan(fixture.regionCount);
  }
});

test('visible overlap, wrong-number guard, complete and reopen from album; Arena is fresh', async ({ page }) => {
  const { entry, regions, palette } = await loadPack(page);
  await openPack(page, entry, 'Start Solo');
  await expect(page.locator("path[id^='region-']")).toHaveCount(3);
  const owner = await page.evaluate(() => {
    const path = document.querySelector<SVGPathElement>("path[id^='region-']")!;
    const screen = new DOMPoint(180, 110).matrixTransform(path.getScreenCTM()!);
    return document.elementsFromPoint(screen.x, screen.y).find(({ id }) => id.startsWith('region-'))?.id.slice(7);
  });
  const overlap = regions.find(({ id }) => id === owner)!;
  expect(palette.find(({ id }) => id === overlap.paletteId)?.hex).toBe('#77AA55');
  const overlapNumber = palette.find(({ id }) => id === overlap.paletteId)!.number;
  await selectNumber(page, overlapNumber);
  await tapRegion(page, overlap, 180, 110);
  await expect(pathFor(page, overlap.id)).toHaveAttribute('fill', 'transparent');
  const victim = regions.find(({ id }) => id !== overlap.id)!;
  await selectNumber(page, overlapNumber);
  await tapRegion(page, victim);
  await expect(page.getByRole('status')).toContainText('matching number');
  expect((await saved(page, 'solo'))[0].regionIds).toEqual([overlap.id]);
  for (const region of regions.filter(({ id }) => id !== overlap.id)) {
    await selectNumber(page, palette.find(({ id }) => id === region.paletteId)!.number);
    await tapRegion(page, region);
  }
  await expect(page.getByRole('img', { name: `Finished ${entry.title}` })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Album', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(entry.title) }).click();
  await page.getByRole('button', { name: 'View finished Solo' }).click();
  await expect(page.getByRole('img', { name: `Finished ${entry.title}` })).toBeVisible();
  await page.getByRole('button', { name: 'Arena', exact: true }).click();
  await page.getByRole('button', { name: `Smart Duel · ${entry.title}` }).click();
  await expect(page.getByTestId('player-progress')).toHaveText('0/3');
  expect((await saved(page, 'solo'))[0].regionIds).toHaveLength(3);
});

test('Studio accepts a custom HEX, keeps it separate from Solo and resumes its visual fill', async ({ page }) => {
  const { entry, regions, palette } = await loadPack(page);
  const color = '#b4d4aa';
  expect(palette.some(({ hex }) => hex.toLowerCase() === color)).toBe(false);
  await openPack(page, entry, 'Start Studio');
  await expect(pathFor(page, regions[0].id)).toBeVisible();
  await page.getByLabel('Custom paint color').fill(color);
  await tapRegion(page, regions[0]);
  await expect(pathFor(page, regions[0].id)).toHaveAttribute('fill', color);
  expect((await saved(page, 'studio'))[0].customColors[regions[0].id]).toBe(color);
  expect(await saved(page, 'solo')).toEqual([]);
  await page.reload();
  await page.getByRole('button', { name: 'Resume Studio' }).click();
  await expect(pathFor(page, regions[0].id)).toHaveAttribute('fill', color);
});

test('a new verified version starts empty; mismatched bytes never start', async ({ page }) => {
  const { entry, regions } = await loadPack(page);
  await openPack(page, entry, 'Start Solo');
  await expect(pathFor(page, regions[0].id)).toBeVisible();
  await tapRegion(page, regions[0]);
  await expect(pathFor(page, regions[0].id)).toHaveAttribute('fill', 'transparent');
  await page.reload();
  await page.getByRole('button', { name: 'Resume Solo' }).click();
  await expect(pathFor(page, regions[0].id)).toHaveAttribute('fill', 'transparent');

  const version = '9.9.9';
  const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
  const existing = await catalog(page);
  const files = Object.fromEntries(await Promise.all(['artwork.json', 'regions.json', 'paint.json', 'palette.json', 'card-lineart.svg'].map(async (name) =>
    [name, await (await page.request.get(packFolder(entry) + name)).body()])));
  const geometry = JSON.parse(files['regions.json'].toString());
  files['regions.json'] = Buffer.from(JSON.stringify({ ...geometry, artworkVersion: version }));
  const contentHash = digest(Buffer.concat(['regions.json', 'paint.json', 'palette.json'].map((file) => files[file])));
  const manifest = JSON.parse(files['artwork.json'].toString());
  files['artwork.json'] = Buffer.from(JSON.stringify({ ...manifest, version, contentHash, runtime: { ...manifest.runtime, contentHash } }));
  const releaseHash = digest(Object.keys(files).sort().map((file) => `${file} ${digest(files[file])}\n`).join(''));
  const updated = { ...entry, version, contentHash, releaseHash, manifest: entry.manifest.replace(entry.version, version), thumbnail: entry.thumbnail.replace(entry.version, version) };
  let tamper = false;
  await page.route('**/api/v1/catalog', (route) => route.fulfill({ json: { schemaVersion: 1, revision: 'version-probe', artworks: [...existing.filter(({ id }) => id !== entry.id), updated] } }));
  await page.route(`**${packFolder(updated)}*`, (route) => {
    const file = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const body = tamper && file === 'paint.json' ? Buffer.concat([files[file], Buffer.from(' ')]) : files[file];
    return route.fulfill({ body, contentType: file.endsWith('.svg') ? 'image/svg+xml' : 'application/json' });
  });
  await openPack(page, updated, 'Start Solo');
  await expect(page.getByTestId('player-progress')).toHaveText('0/3');
  expect((await saved(page, 'solo'))[0].key).toContain(entry.version);
  tamper = true;
  await openPack(page, updated, 'Start Solo');
  await expect(page.getByRole('alert')).toContainText('Couldn’t open this artwork');
  await expect(page.getByTestId('player-progress')).toHaveCount(0);
});

test('bot-only fills never enter the album; actual player fills do', async ({ page }) => {
  const { entry, regions, palette } = await loadPack(page);
  await page.clock.install();
  await openPack(page, entry, 'Start Smart Duel');
  await expect(page.getByTestId('bot-progress')).toHaveText('0/3');
  await page.clock.fastForward(8200);
  await expect(page.getByTestId('bot-progress')).toHaveText('2/3');
  expect(await saved(page, 'solo')).toEqual([]);
  const region = regions[0];
  await selectNumber(page, palette.find(({ id }) => id === region.paletteId)!.number);
  await tapRegion(page, region);
  await expect(page.getByTestId('player-progress')).toHaveText('1/3');
  expect((await saved(page, 'solo'))[0].regionIds).toEqual([region.id]);
  await page.clock.fastForward(23_000);
  await expect(page.getByText('The bot won')).toBeVisible();
  expect((await saved(page, 'solo'))[0].regionIds).toEqual([region.id]);
});

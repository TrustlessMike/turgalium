import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const asset = (file: string) => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
const { renderUiIcon } = await import(new URL('../public/turgalium-svg.js', import.meta.url).href);
const sprite = asset('icons/controls.svg');
const symbols = [...sprite.matchAll(/<symbol id="([\w-]+)" viewBox="0 0 24 24">/g)].map(m => m[1]);

test('the UI renders every drawing from the local icon sheet', () => {
  assert.ok(symbols.length > 0);
  assert.equal(new Set(symbols).size, symbols.length);
  assert.equal(symbols.length, sprite.match(/<symbol\b/g)?.length);
  assert.doesNotMatch(sprite, /<(?:script|foreignObject|image)\b|\bhref=/i);
  const page = asset('index.html');
  const src = page.match(/<use href="(\/icons\/controls\.svg\?v=\d+)#/)?.[1];
  assert.ok(src);
  assert.ok(asset('sw.js').includes(src));
  for (const name of symbols) {
    const svg = renderUiIcon(name);
    assert.ok(svg.includes(`<use href="${src}#${name}"`), name);
    assert.match(svg, /aria-hidden="true"/);
  }
  for (const [, ref, name] of page.matchAll(/<use href="([^"]*controls\.svg[^#]*)#([^"]+)"/g)) {
    assert.equal(ref, src);
    assert.ok(symbols.includes(name), name);
  }
  for (const file of ['app.js', 'portfolio-monte-carlo-ui.js', 'preservation.js', 'preservation-tools.js']) {
    for (const [, name] of asset(file).matchAll(/\b(?:createUiIcon|uiIcon|uiIconSvg|renderUiIcon)\(['"]([\w-]+)['"]/g)) {
      assert.ok(symbols.includes(name), `${file} references a missing icon ${name}`);
    }
  }
});

test('the UI limits icon names to known symbols and bounds their size', () => {
  for (const name of ['', 'missing', 'other.svg#scan', 'https://example.com/icon', '"><image>', '__proto__']) {
    assert.equal(renderUiIcon(name), '');
  }
  assert.equal(renderUiIcon('  SWEEP  '), renderUiIcon('sweep'));
  assert.match(renderUiIcon('scan', 1), /width="10" height="10"/);
  assert.match(renderUiIcon('scan', 90), /width="48" height="48"/);
  assert.match(renderUiIcon('scan', '12px'), /width="14" height="14"/);
});

test('the SVG sheet keeps its XML comments valid and every symbol has a motion track', () => {
  // A double hyphen in a single comment breaks all external <use> references.
  for (const [, comment] of sprite.matchAll(/<!--([\s\S]*?)-->/g)) {
    assert.doesNotMatch(comment, /--|-$/);
  }
  const tracks = [...sprite.matchAll(/<symbol id="([\w-]+)"[^>]*>([\s\S]*?)<\/symbol>/g)];
  assert.equal(tracks.length, symbols.length);
  for (const [, name, body] of tracks) {
    assert.match(body, /var\(--tg-(?:pulse|follow|turn),0\)/, name);
  }
});

test('each scene has 42 transparent WebP frames on the player grid', () => {
  for (const name of ['sweep', 'portfolio', 'assistant', 'wallet', 'activity']) {
    const sheet = readFileSync(new URL(`../public/art/motion/${name}.webp`, import.meta.url));
    assert.equal(sheet.toString('ascii', 8, 16), 'WEBPVP8X', name);
    assert.ok(sheet[20] & 0x10, `${name} should have an alpha channel`);
    const width = sheet.readUIntLE(24, 3) + 1;
    const height = sheet.readUIntLE(27, 3) + 1;
    assert.equal(width / 6, height / 7, name);
    assert.equal(width % 6, 0, name);
  }
});

test('installable app icons contain the advertised pixel sizes', () => {
  const { icons } = JSON.parse(asset('manifest.webmanifest'));
  assert.ok(icons.some((icon: { purpose: string }) => icon.purpose === 'maskable'));
  for (const { src, sizes, type } of icons) {
    if (type !== 'image/png') continue;
    const png = readFileSync(new URL('../public' + src, import.meta.url));
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { bundle, resolveImport, buildPage, plausibleTag } from '../tools/build.js';
import { resolve, dirname } from 'node:path';

// The bundler turns the game's ES modules into one classic script. These
// checks pin what the smoke check on dist/ relies on: every module is
// present once, in dependency order, and no module syntax is left.

const built = await bundle();

test('the bundle holds every module of the game once, dependencies first', () => {
  assert.equal(built.order.length, built.modules.size);
  assert.equal(new Set(built.order).size, built.order.length, 'no module twice');
  assert.equal(built.modules.get(built.order.at(-1)).id, 'src/main.js', 'the entry runs last');
  // A dependency comes before the module that imports it.
  for (const file of built.order) {
    const mod = built.modules.get(file);
    for (const dep of mod.deps) {
      const at = built.order.indexOf(resolveImport(file, dep));
      assert.ok(at >= 0 && at < built.order.indexOf(file), `${mod.id}: ${dep} comes first`);
    }
  }
});

test('the bundle is a classic script: no import or export syntax left', () => {
  const code = built.code;
  for (const line of code.split('\n')) {
    assert.ok(!/^\s*(import|export)\b/.test(line), 'module syntax left: ' + line.slice(0, 80));
  }
  assert.ok(code.includes('__req("src/sim/core.js").ZONE'), 'imports read through the registry');
});

test('the bundle keeps each module in its own scope', () => {
  // Private helpers with the same name in several modules stay separate:
  // each module body is its own function, so a name declared in two of them
  // never meets. tiles.js and scene.js both declare `diamondPath` and
  // `inMap`; lowpoly.js, tiles.js and scene.js all declare `HW`.
  const code = built.code;
  const decls = (name) => (code.match(new RegExp(`^(?:const|let|var|function|class) ${name}\\b`, 'gm')) || []).length;
  assert.equal(decls('diamondPath'), 2, 'diamondPath: one per module that declares it');
  assert.equal(decls('HW'), 3, 'HW: one per module that declares it');
  const bodies = (code.match(/^__defs\["([^"]+)"\] = function \(\) \{$/gm) || []).length;
  assert.equal(bodies, built.order.length, 'every module is wrapped in its own function');
});

test('every imported name exists in the module it comes from', () => {
  // The bundler fails the build on a missing export; the same walk here
  // keeps that promise testable without a browser.
  for (const file of built.order) {
    const mod = built.modules.get(file);
    const check = (spec, names) => {
      const target = built.modules.get(resolveImport(file, spec));
      assert.ok(target, `${mod.id}: import of ${spec} resolved`);
      for (const { imported } of names) {
        assert.ok(target.exports.has(imported), `${mod.id}: ${spec} exports ${imported}`);
      }
    };
    for (const imp of mod.imports) check(imp.from, imp.names);
    for (const re of mod.reexports) check(re.from, re.names);
  }
});

test('analytics: no tracker unless PLAUSIBLE_URL is set at build time', async () => {
  // The page as built without the setting: unchanged, nothing from outside.
  const plain = await buildPage({});
  assert.ok(!/collecte\.js/.test(plain), 'no tracker script');
  assert.ok(!/data-domain/.test(plain), 'no data-domain');
  assert.ok(plain.includes('<script src="app.js" defer></script>'), 'the game script is there');
  assert.equal(plausibleTag({}), null);
  assert.equal(plausibleTag({ PLAUSIBLE_URL: '' }), null, 'an empty setting is off');
  assert.equal(plausibleTag({ APP_URL: 'https://hexapolis.example.com' }), null, 'APP_URL alone does nothing');
});

test('analytics: with PLAUSIBLE_URL the built page loads the collector for the APP_URL hostname', async () => {
  const html = await buildPage({ PLAUSIBLE_URL: 'https://stats.example.com', APP_URL: 'https://hexapolis.example.com/play?x=1' });
  // The tag is the last element of the head: it is tied to </head> alone,
  // not to the swap of the game's script tag, so a change there cannot drop it.
  const tag = '<script defer data-domain="hexapolis.example.com" src="https://stats.example.com/js/collecte.js"></script>';
  assert.ok(html.includes(`  ${tag}\n</head>`), 'the tracker tag sits right before </head>');
  assert.ok(html.indexOf(tag) > html.indexOf('<link rel="stylesheet"'), 'after the stylesheet');
  assert.ok(html.indexOf(tag) < html.indexOf('<script src="app.js" defer></script>'), 'and before the game script');
  // A path in the setting is ignored for the script (the collector lives at
  // the host's root), and a port in APP_URL is dropped from the hostname.
  const other = plausibleTag({ PLAUSIBLE_URL: 'https://stats.example.com/some/path/', APP_URL: 'https://city.example.org:8443/' });
  assert.equal(other, '<script defer data-domain="city.example.org" src="https://stats.example.com/js/collecte.js"></script>');
  // Hostnames and URLs with characters that matter in HTML are escaped.
  const odd = plausibleTag({ PLAUSIBLE_URL: 'https://stats.example.com', APP_URL: 'https://x"y.example.com' });
  assert.ok(odd.includes('data-domain="x&quot;y.example.com"'), odd);
});

test('analytics: a setting that would count nothing stops the build with a reason', () => {
  const bad = (env, re) => assert.throws(() => plausibleTag(env), re);
  bad({ PLAUSIBLE_URL: 'not a url', APP_URL: 'https://x.example' }, /PLAUSIBLE_URL is not a URL/);
  bad({ PLAUSIBLE_URL: 'ftp://stats.example.com', APP_URL: 'https://x.example' }, /http\(s\)/);
  bad({ PLAUSIBLE_URL: 'https://stats.example.com' }, /APP_URL is not/);
  bad({ PLAUSIBLE_URL: 'https://stats.example.com', APP_URL: 'nope' }, /APP_URL is not a URL/);
  bad({ PLAUSIBLE_URL: 'https://stats.example.com', APP_URL: 'file:///tmp/x.html' }, /no hostname/);
});

test('icons: the page links favicon.ico and apple-touch-icon.png, and the committed files are what tools/icons.js draws', async () => {
  const { readFile } = await import('node:fs/promises');
  const { PAGE_FILES } = await import('../tools/build.js');
  const { ICON_FILES } = await import('../tools/icons.js');
  const html = await buildPage({});
  for (const name of Object.keys(ICON_FILES)) {
    assert.ok(html.includes(`href="${name}"`), `the page links ${name}`);
    assert.ok(PAGE_FILES.includes(name), `the build copies ${name}`);
    const onDisk = await readFile(new URL('../' + name, import.meta.url));
    assert.ok(onDisk.equals(ICON_FILES[name]()), `${name} is up to date (run node tools/icons.js)`);
  }
  assert.ok(!html.includes('href="data:'), 'no data: icon left: crawlers and iOS do not read it');
});

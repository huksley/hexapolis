// Builds the static version of the game into dist/.
// Usage: node tools/build.js        (npm run build)
//
// Zero dependencies. The game is plain ES modules with relative imports, so
// the build does three things:
//   1. Bundles src/main.js and every module it imports into one classic
//      script, dist/app.js: no import/export left, so it also runs from
//      file:// and from hosts that do not send a JavaScript MIME type for
//      .js files. Modules keep their own scope (private helpers with the
//      same name in two files stay separate) and their evaluation order.
//   2. Writes dist/index.html: the same page, pointing at the bundle with a
//      relative path.
//   3. Copies the files the page links by a relative path (PAGE_FILES): the
//      stylesheet and the icons. Nothing else is needed: sprites and audio
//      are generated in code, and the page loads nothing from outside.
// Every path in dist/ is relative, so the folder can be served from any
// directory, or opened directly (file://dist/index.html).
//
// Analytics (optional): with PLAUSIBLE_URL set at build time the page gets
// the tracker's script tag, pointing at <PLAUSIBLE_URL>/js/collecte.js and
// reporting the hostname of APP_URL as its data-domain. Without
// PLAUSIBLE_URL the page is written unchanged and loads nothing from
// outside. The dev page (npm start) never carries the tracker.
import { readFile, writeFile, mkdir, rm, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const ENTRY = 'src/main.js';
// The files index.html links by a relative path; each is copied into dist/.
// The icons are drawn by tools/icons.js (node tools/icons.js rewrites them).
export const PAGE_FILES = ['styles/main.css', 'favicon.ico', 'apple-touch-icon.png'];

const IMPORT_RE = /^[ \t]*import\s+(?:([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"]\s*;?[ \t]*$/gm;
// import('./x.js') : a module loaded on first use. The bundle has no module
// loader, so it becomes a promise of the module already in the bundle.
const DYNAMIC_IMPORT_RE = /\bimport\(\s*['"](\.[^'"]+)['"]\s*(?:,[^)]*)?\)/g;
const REEXPORT_RE = /^[ \t]*export\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]\s*;?[ \t]*$/gm;
const EXPORT_LIST_RE = /^[ \t]*export\s*\{([\s\S]*?)\}\s*;?[ \t]*$/gm;

function fail(msg) {
  console.error('build: ' + msg);
  process.exit(1);
}

// Parse one module: its dependencies, the names it imports from each, the
// names it exports and the code with import/export syntax taken out.
function parse(id, source) {
  const imports = []; // { from, names: [{ imported, local }] }
  const reexports = []; // { from, names: [{ imported, local }] }
  const exports = new Map(); // exported name -> local name
  const deps = new Set();
  let code = source;

  code = code.replace(IMPORT_RE, (all, clause, spec) => {
    const names = [];
    let namespace = null; // import * as name
    if (clause) {
      const ns = clause.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/);
      if (ns) namespace = ns[1];
    }
    if (clause && !namespace) {
      const m = clause.match(/^\{([\s\S]*)\}$/);
      if (!m) fail(`${id}: unsupported import form: ${all.trim()}`);
      for (const part of m[1].split(',')) {
        const t = part.trim();
        if (!t) continue;
        const as = t.split(/\s+as\s+/);
        if (as.length === 2) names.push({ imported: as[0].trim(), local: as[1].trim() });
        else names.push({ imported: t, local: t });
      }
    }
    imports.push({ from: spec, names, namespace });
    deps.add(spec);
    return '';
  });
  code = code.replace(DYNAMIC_IMPORT_RE, (all, spec) => {
    deps.add(spec);
    return `__load(__self, ${JSON.stringify(spec)})`;
  });
  code = code.replace(REEXPORT_RE, (all, list, spec) => {
    const names = list.split(',').map((s) => s.trim()).filter(Boolean).map((t) => {
      const as = t.split(/\s+as\s+/);
      return as.length === 2 ? { imported: as[0].trim(), local: as[1].trim() } : { imported: t, local: t };
    });
    reexports.push({ from: spec, names });
    deps.add(spec);
    return '';
  });
  code = code.replace(EXPORT_LIST_RE, (all, list) => {
    for (const part of list.split(',')) {
      const t = part.trim();
      if (!t) continue;
      const as = t.split(/\s+as\s+/);
      // export { local as exported }
      if (as.length === 2) exports.set(as[1].trim(), as[0].trim());
      else exports.set(t, t);
    }
    return '';
  });
  // export const/let/var/function/class/async function: drop the keyword,
  // remember the declared names (a declaration can bind several names).
  code = code.replace(/^[ \t]*export[ \t]+((?:async[ \t]+)?(?:function\*?|class|const|let|var)\b)/gm, (all, kw) => {
    return kw;
  });
  // Collect declared names from the original source, where `export` is still
  // in front, so that only exported declarations are recorded.
  const decl = /^[ \t]*export[ \t]+(?:async[ \t]+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/gm;
  for (const m of source.matchAll(decl)) exports.set(m[1], m[1]);
  const listDecl = /^[ \t]*export[ \t]+(?:const|let|var)[ \t]+([^=;\n]+?)[ \t]*(?:=|;|$)/gm;
  for (const m of source.matchAll(listDecl)) {
    // Only simple identifiers are supported (no destructuring).
    for (const name of m[1].split(',')) {
      const n = name.trim();
      if (!/^[A-Za-z_$][\w$]*$/.test(n)) fail(`${id}: unsupported declaration form: export ${m[0].trim()}`);
      exports.set(n, n);
    }
  }
  if (/^[ \t]*(?:import|export)\b/m.test(code)) fail(`${id}: leftover import/export syntax`);
  return { id, imports, reexports, exports, deps, code };
}

// Absolute path of `spec` imported from the module at `fromFile`.
export function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) fail(`only relative imports are supported, got ${spec}`);
  return resolve(dirname(fromFile), spec);
}

export async function bundle(entryRel = ENTRY) {
  const entry = join(root, entryRel);
  const modules = new Map(); // absolute path -> parsed module
  const order = []; // evaluation order (dependencies first)
  const seen = new Set();

  async function load(file) {
    if (seen.has(file)) return;
    seen.add(file);
    const source = await readFile(file, 'utf8');
    const mod = parse(relative(root, file).split(sep).join('/'), source);
    modules.set(file, mod);
    for (const spec of mod.deps) {
      await load(resolveImport(file, spec));
    }
    order.push(file);
  }
  await load(entry);

  // Each module becomes a function returning its exports. Dependents read
  // them through the registry object at call time (live bindings: a const
  // declared later in the bundle is seen with its final value when used).
  const parts = [];
  for (const file of order) {
    const mod = modules.get(file);
    const out = [];
    // A dynamic import inside this module names its target relative to
    // this file; it resolves to the bundled module's exports.
    const loads = {};
    for (const spec of mod.deps) loads[spec] = modKey(resolveImport(file, spec));
    out.push(`__loads[${JSON.stringify(modKey(file))}] = ${JSON.stringify(loads)};`);
    out.push(`// ---- ${mod.id} ----`);
    out.push(`__defs[${JSON.stringify(modKey(file))}] = function () {`);
    out.push(`const __self = ${JSON.stringify(modKey(file))};`);
    for (const imp of mod.imports) {
      const from = resolve(dirname(file), imp.from);
      const target = modules.get(from);
      if (imp.namespace) {
        out.push(`const ${imp.namespace} = __req(${JSON.stringify(modKey(from))});`);
      }
      for (const { imported, local } of imp.names) {
        if (!target.exports.has(imported)) fail(`${mod.id}: ${imp.from} does not export ${imported}`);
        out.push(`const ${local} = __req(${JSON.stringify(modKey(from))}).${target.exports.get(imported)};`);
      }
    }
    out.push(mod.code);
    const exp = [];
    for (const [exported, local] of mod.exports) {
      exp.push(`${JSON.stringify(exported)}: ${local}`);
    }
    for (const re of mod.reexports) {
      const from = resolve(dirname(file), re.from);
      const target = modules.get(from);
      for (const { imported, local } of re.names) {
        if (!target.exports.has(imported)) fail(`${mod.id}: ${re.from} does not export ${imported}`);
        exp.push(`${JSON.stringify(local)}: __req(${JSON.stringify(modKey(from))}).${target.exports.get(imported)}`);
      }
    }
    out.push(`return { ${exp.join(', ')} };`);
    out.push('};');
    parts.push(out.join('\n'));
  }

  return { code: parts.join('\n'), order, modules };
}

function modKey(file) {
  return relative(root, file).split(sep).join('/');
}

function shortId(id) {
  return id.replace(/^src\//, '').replace(/\.js$/, '').replace(/[^A-Za-z0-9]+/g, '_');
}


async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
return out;
}

// The tracker's script tag for the built page, or null when analytics is
// off (no PLAUSIBLE_URL). The script is loaded from PLAUSIBLE_URL (the
// scheme and host of the collector, e.g. https://stats.example.com) at
// its /js/collecte.js path, and reports the hostname of APP_URL. A value
// that is not a URL, or a missing APP_URL, throws: the build stops rather
// than write a tag that would silently count nothing.
export function plausibleTag(env = process.env) {
  const base = env.PLAUSIBLE_URL;
  if (!base) return null;
  let script;
  try {
    script = new URL('/js/collecte.js', base).toString();
  } catch {
    throw new Error(`PLAUSIBLE_URL is not a URL: ${base}`);
  }
  if (!/^https?:$/.test(new URL(script).protocol)) throw new Error(`PLAUSIBLE_URL must be http(s): ${base}`);
  if (!env.APP_URL) throw new Error('PLAUSIBLE_URL is set but APP_URL is not: the tracker needs the site hostname (data-domain)');
  let domain;
  try {
    domain = new URL(env.APP_URL).hostname;
  } catch {
    throw new Error(`APP_URL is not a URL: ${env.APP_URL}`);
  }
  if (!domain) throw new Error(`APP_URL has no hostname: ${env.APP_URL}`);
  const attr = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<script defer data-domain="${attr(domain)}" src="${attr(script)}"></script>`;
}

// The page for dist/: index.html with the bundle's script tag in place of
// the module tag, and the tracker's tag before it when analytics is on.
export async function buildPage(env = process.env) {
  let html = await readFile(join(root, 'index.html'), 'utf8');
  const tag = /<script type="module" src="src\/main\.js"><\/script>/;
  if (!tag.test(html)) fail('index.html: module script tag not found');
  html = html.replace(tag, '<script src="app.js" defer></script>');
  // The tracker is its own step, tied only to the page's </head>, so a
  // change to the script swap above cannot drop it. A page without
  // </head> stops the build rather than building without the tracker.
  const tracker = plausibleTag(env);
  if (tracker) {
    if (!html.includes('</head>')) fail('index.html: no </head> to put the tracker script before');
    html = html.replace('</head>', `  ${tracker}\n</head>`);
  }
  const other = PAGE_FILES.reduce((rest, f) => rest.split(`href="${f}"`).join(''), html);
  if (/src="src\//.test(html) || /href="(?!data:)/.test(other)) fail('index.html: unexpected external reference');
  return html;
}

async function main() {
  const { code, order } = await bundle();
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });

  const files = order.map((file) => modKey(file));
  const final = `// Hexapolis — built ${new Date().toISOString().slice(0, 10)} from src/ by tools/build.js. Do not edit.
// One classic script: every ES module of the game, each in its own scope,
// evaluated once and in dependency order (dependencies first).
(function () {
'use strict';
const __defs = Object.create(null);
const __cache = Object.create(null);
const __loads = Object.create(null); // per module: the dynamic imports it makes, by specifier
// Returns a module's exports, running the module the first time it is asked for.
function __req(key) {
  if (__cache[key]) return __cache[key];
  const exports = {};
  __cache[key] = exports; // a module asked for again while it runs gets this
  const made = __defs[key]();
  if (made) Object.assign(exports, made);
  return exports;
}
// The bundle's import(): the module is already here, so this resolves to
// its exports at once (as a promise, like the real one).
function __load(fromKey, spec) {
  return Promise.resolve(__req(__loads[fromKey][spec]));
}
${code}
__req(${JSON.stringify(modKey(join(root, ENTRY)))});
})();
`;
  await writeFile(join(dist, 'app.js'), final);

  // The page: the same document, pointing at the bundle (and at the
  // tracker's script when PLAUSIBLE_URL is set). The build says whether
  // the tracker is in the page it is about to write, so a build that was
  // meant to carry it cannot pass silently without it.
  const page = await buildPage();
  const domain = process.env.APP_URL ? new URL(process.env.APP_URL).hostname : null;
  if (process.env.PLAUSIBLE_URL) {
    if (!page.includes('data-domain=')) fail('PLAUSIBLE_URL is set but the built page has no tracker');
    console.log(`analytics: tracker for ${domain} from ${process.env.PLAUSIBLE_URL}`);
  } else {
    console.log('analytics: off (PLAUSIBLE_URL not set in this build environment)');
  }
  await writeFile(join(dist, 'index.html'), page);

  // The stylesheet and the icons.
  for (const f of PAGE_FILES) {
    await mkdir(dirname(join(dist, f)), { recursive: true });
    await writeFile(join(dist, f), await readFile(join(root, f)));
  }

  const kb = (n) => (n / 1024).toFixed(0) + ' KB';
  const sizes = await Promise.all(['index.html', 'app.js', ...PAGE_FILES].map(async (f) => [f, (await stat(join(dist, f))).size]));
  console.log(`build: ${order.length} modules -> dist/ (${sizes.map(([f, n]) => `${f} ${kb(n)}`).join(', ')})`);
  console.log('serve it:  npx serve dist   or   python3 -m http.server -d dist   or   open dist/index.html');
}

// Run when started as a script (npm run build), not when imported by a test.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => fail(e.stack || String(e)));
}

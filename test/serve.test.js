import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The static server: it serves the folder it is given (dist/ for npm start,
// the project for npm run dev) and never lets a browser cache a file, so a
// rebuilt dist/ shows on the next reload.

const serve = fileURLToPath(new URL('../tools/serve.js', import.meta.url));

async function startServer(folder, files) {
  const root = mkdtempSync(join(tmpdir(), 'citysim-serve-'));
  const base = folder ? join(root, folder) : root;
  mkdirSync(base, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(resolve(base, name, '..'), { recursive: true });
    writeFileSync(join(base, name), body);
  }
  // Away from the ports the dev servers and the shot tool use (44913 and
  // up): a port in use would look like a server that failed to start.
  const port = 45100 + Math.floor(Math.random() * 400);
  // The folder is resolved from the server's working directory, so the
  // test names the temp folder itself (npm start names dist/ there).
  const child = spawn(process.execPath, [serve, String(port), folder ? base : root], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error('server did not start')), 5000);
    child.stdout.on('data', (d) => { if (String(d).includes('running at')) { clearTimeout(timer); ok(); } });
    child.on('exit', (code) => { clearTimeout(timer); no(new Error('server exited ' + code)); });
  });
  const get = async (path) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: res.status, headers: res.headers, body: await res.text() };
  };
  const stop = () => new Promise((ok) => { child.on('exit', ok); child.kill(); });
  return { get, stop, port };
}

test('the server sends every file with Cache-Control: no-store', async (t) => {
  const s = await startServer('dist', { 'index.html': '<p>built</p>', 'app.js': 'console.log(1)', 'styles/main.css': 'body{}' });
  t.after(s.stop);
  for (const path of ['/', '/app.js', '/styles/main.css']) {
    const r = await s.get(path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get('cache-control'), 'no-store', `${path}: not cached`);
  }
  assert.equal((await s.get('/')).body, '<p>built</p>', 'a folder path serves its index.html');
});

test('the server serves the folder it is given and nothing outside it', async (t) => {
  const s = await startServer('dist', { 'index.html': 'dist page', 'app.js': 'x' });
  t.after(s.stop);
  assert.equal((await s.get('/')).body, 'dist page');
  assert.equal((await s.get('/app.js')).status, 200);
  // The source tree is not under dist/, so it is not served.
  assert.equal((await s.get('/src/main.js')).status, 404);
  assert.equal((await s.get('/package.json')).status, 404);
  // A missing file in dist/ says to build first.
  assert.match((await s.get('/missing.js')).body, /npm run build/);
  // A path that climbs out of the folder is refused. (fetch() would
  // normalise the ".." away, so the request is sent raw.)
  const raw = await new Promise((ok, no) => {
    const sock = connect(s.port, '127.0.0.1', () => sock.write('GET /../package.json HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
    let out = '';
    sock.on('data', (d) => { out += d; });
    sock.on('end', () => ok(out));
    sock.on('error', no);
  });
  // (Node normalises the path before the handler sees it: a missing file.)
  assert.match(raw.split('\r\n')[0], / 40[34] /, raw.split('\r\n')[0]);
  assert.ok(!raw.includes('"scripts"'), 'nothing from outside the folder');
  const dev = await startServer('', { 'index.html': 'dev page', 'src/main.js': 'y' });
  t.after(dev.stop);
  assert.equal((await dev.get('/')).body, 'dev page');
  assert.equal((await dev.get('/src/main.js')).status, 200, 'the source is served by npm run dev');
});

test('npm start serves dist/ and npm run dev the source', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.start, 'node tools/serve.js 8080 dist');
  assert.equal(pkg.scripts.dev, 'node tools/serve.js 8080 .');
});

import { readFileSync } from 'node:fs';

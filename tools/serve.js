// Zero-dependency static file server for the game.
// Usage: node tools/serve.js [port] [folder]
//   npm start        node tools/serve.js 8080 dist   the built game (dist/)
//   npm run dev      node tools/serve.js 8080 .     the source files, for
//                                                     working on the code
// The folder defaults to the project root. Every file is sent with
// Cache-Control: no-store, so a page reloaded after a rebuild shows the new
// build and the browser never keeps an old one.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.argv[2] || process.env.PORT || 8080);
const root = resolve(projectRoot, process.argv[3] || '.');
const visible = (reqPath) => {
  let path = decodeURIComponent(new URL(reqPath, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(root, path));
  if (!file.startsWith(root.endsWith(sep) ? root : root + sep)) return null;
  return file;
};

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.md': 'text/markdown; charset=utf-8',
};

createServer(async (req, res) => {
  try {
    const file = visible(req.url);
    if (!file) {
      res.writeHead(403, { 'Cache-Control': 'no-store' }).end('forbidden');
      return;
    }
    const body = await readFile(file);
    // Nothing is cached, not even for the few seconds a normal "no-cache"
    // would allow a reload to reuse: what is on disk is what is served.
    res.writeHead(200, {
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    }).end(body);
  } catch {
    // A missing file is a plain 404; a missing folder (npm start before the
    // first build) says what to do.
    const hint = root.endsWith(sep + 'dist') ? ' (run "npm run build" first)' : '';
    res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end(`not found${hint}`);
  }
}).listen(port, () => {
  console.log(`citysim running at http://localhost:${port}/ (serving ${root}, no caching)`);
});

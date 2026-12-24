// npm run dev            -> the app as deployed
// npm run dev -- --db X  -> also syncs, using a local Postgres database X loaded with supabase/schema.sql
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, normalize, extname } from 'node:path';

const root = process.env.ROOT || new URL('..', import.meta.url).pathname.replaceAll('%20', ' ');
const db = process.argv.includes('--db') ? process.argv[process.argv.indexOf('--db') + 1] : null;
const port = Number(process.env.PORT || 8123);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

function rpc({ p_group, p_since, p_changes }) {
  return new Promise((resolve, reject) => {
    const args = ['-qAtX', '-v', 'ON_ERROR_STOP=1', '-d', db, '-v', `g=${p_group}`, '-v', `s=${Number(p_since)}`, '-v', `c=${JSON.stringify(p_changes)}`];
    const p = spawn('psql', args);
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => (code ? reject(new Error(err)) : resolve(out)));
    p.stdin.end("set role anon; select public.evens_sync(:'g', :'s'::bigint, :'c'::jsonb);");
  });
}

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    if (db && req.method === 'POST' && pathname === '/rest/v1/rpc/evens_sync') {
      let body = '';
      for await (const chunk of req) body += chunk;
      try {
        const out = await rpc(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(out);
      } catch (e) { res.writeHead(400).end(JSON.stringify({ message: e.message })); }
      return;
    }
    if (db && pathname === '/config.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' })
        .end("export const SUPABASE_URL = location.origin; export const SUPABASE_KEY = 'local';");
      return;
    }
    const file = normalize(decodeURIComponent(pathname)).replace(/\/$/, '/index.html');
    const data = await readFile(join(root, file));
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(data);
  } catch { res.writeHead(404).end('Not found'); }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}${db ? ` (syncing with ${db})` : ''}`));

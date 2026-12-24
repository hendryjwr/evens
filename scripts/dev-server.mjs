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

const sql = (v) => (v == null ? 'null' : `'${String(v).replaceAll("'", "''")}'`);
const calls = {
  evens_sync: (a) => `select public.evens_sync(${sql(a.p_group)}, ${Number(a.p_since)}, ${sql(JSON.stringify(a.p_changes))}::jsonb);`,
  evens_photo_put: (a) => `select public.evens_photo_put(${sql(a.p_group)}, ${sql(a.p_id)}, ${sql(a.p_data)});`,
  evens_photo_get: (a) => `select to_jsonb(public.evens_photo_get(${sql(a.p_group)}, ${sql(a.p_id)}));`,
};

function rpc(name, args) {
  return new Promise((resolve, reject) => {
    const p = spawn('psql', ['-qAtX', '-v', 'ON_ERROR_STOP=1', '-d', db]);
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => (code ? reject(new Error(err)) : resolve(out)));
    p.stdin.end(`set role anon; ${calls[name](args)}`);
  });
}

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    const name = pathname.replace('/rest/v1/rpc/', '');
    if (db && req.method === 'POST' && calls[name]) {
      let body = '';
      for await (const chunk of req) body += chunk;
      try {
        const out = await rpc(name, JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(out.trim() || 'null');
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

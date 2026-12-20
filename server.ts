import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApiRequest } from './mediaProxy';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.m4s': 'video/mp4',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.webm': 'video/webm',
};

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse) {
  const distDir = path.resolve(__dirname, 'dist');
  let pathname = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`).pathname;
  if (pathname === '/' || pathname === '') pathname = '/index.html';

  let filePath = path.join(distDir, pathname);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    res.statusCode = 404;
    res.end('Not Found. Please run `npm run build` first.');
    return;
  }

  if (filePath.endsWith('index.html')) {
    try {
      let html = fs.readFileSync(filePath, 'utf-8');
      const clientId = process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '';
      const apiKey = process.env.GOOGLE_API_KEY || process.env.VITE_GOOGLE_API_KEY || '';
      const configScript = `
    <script>
      window.process = window.process || { env: {} };
      window.process.env = window.process.env || {};
      window.process.env.GOOGLE_CLIENT_ID = ${JSON.stringify(clientId)};
      window.process.env.GOOGLE_API_KEY = ${JSON.stringify(apiKey)};
      window.NEBULA_CONFIG = {
        GOOGLE_CLIENT_ID: ${JSON.stringify(clientId)},
        GOOGLE_API_KEY: ${JSON.stringify(apiKey)}
      };
    </script>`;
      html = html.replace('</head>', `${configScript}\n  </head>`);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(html);
      return;
    } catch {}
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  fs.createReadStream(filePath).pipe(res);
}

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = '0.0.0.0';

const server = http.createServer(async (req, res) => {
  if (req.url && req.url.startsWith('/api/')) {
    try {
      await handleApiRequest(req, res, () => serveStatic(req, res));
    } catch (err: any) {
      console.error('[API Error]', err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: err.message }));
      }
    }
  } else {
    serveStatic(req, res);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\nNebula-Panda Cinema Server running on http://${HOST}:${PORT}`);
});

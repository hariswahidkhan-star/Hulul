/** The Express application (no listening): used by the server entry point and by integration tests. */
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadUser } from './auth';
import { api } from './routes/api';
import { pageCsp } from './ai/csp';

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  // Page security policy (not on API responses, which set their own where needed).
  if (!req.path.startsWith('/api/')) res.setHeader('Content-Security-Policy', pageCsp());
  next();
});
app.use(loadUser);
app.use('/api', api);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found.' }));

// Production: serve the built client with SPA fallback.
const clientDir = resolve('dist/client');
if (existsSync(clientDir)) {
  app.use(express.static(clientDir, { index: false, maxAge: '1h' }));
  app.get('*', (_req, res) => res.sendFile(resolve(clientDir, 'index.html')));
}

app.use((err: Error & { code?: string }, _req: Request, res: Response, _next: NextFunction) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'A file is larger than the allowed size.' });
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: 'Too many files in one upload.' });
  console.error('[api] unhandled error', err);
  res.status(500).json({ error: 'An unexpected error occurred. The incident has been logged.' });
});


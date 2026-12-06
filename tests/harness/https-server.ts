/**
 * Local loopback HTTPS server for the F9 / A57 acceptance cases.
 *
 * Usage (tests, harness imported directly):
 *   const server = await startHttpsServer({ root, port: 0 });
 *   process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // test process only
 *
 * Usage (acceptance rerun, standalone):
 *   node tests/harness/https-server.ts [--port 8443] [--root <dir>]
 *   -> prints MUP_HTTPS_URL=https://127.0.0.1:<port> (default port 8443,
 *      overridable with MUP_HTTPS_PORT).
 *
 * The server uses a self-signed certificate committed under
 * tests/fixtures/https/ (CN=localhost, SAN DNS:localhost,IP:127.0.0.1).
 * Production code never disables certificate verification; only the test
 * process sets NODE_TLS_REJECT_UNAUTHORIZED=0.
 */

import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface HttpsServerOptions {
  /** directory served at /, default tests/fixtures/native-basic */
  root?: string;
  certFile?: string;
  keyFile?: string;
  /** 0 picks an ephemeral port; default MUP_HTTPS_PORT or 8443 */
  port?: number;
  host?: string;
}

export interface HttpsServerHandle {
  port: number;
  baseUrl: string;
  root: string;
  close(): Promise<void>;
}

const HARNESS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CERT_FILE = path.join(HARNESS_DIR, '..', 'fixtures', 'https', 'cert.pem');
const DEFAULT_KEY_FILE = path.join(HARNESS_DIR, '..', 'fixtures', 'https', 'key.pem');
export const DEFAULT_FIXTURE_ROOT = path.join(HARNESS_DIR, '..', 'fixtures', 'native-basic');
export const DEFAULT_PORT = 8443;

/** Explicit port > MUP_HTTPS_PORT > 8443 (the port fixture manifests use). */
export function resolvePort(port?: number): number {
  if (port !== undefined) return port;
  const raw = process.env.MUP_HTTPS_PORT;
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
      throw new Error('MUP_HTTPS_PORT must be an integer between 0 and 65535, got "' + raw + '"');
    }
    return parsed;
  }
  return DEFAULT_PORT;
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text + '\n');
}

function handleRequest(req: IncomingMessage, res: ServerResponse, root: string, port: number): void {
  const requestUrl = req.url ?? '/';
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(requestUrl, 'https://127.0.0.1').pathname);
  } catch {
    sendText(res, 400, 'bad request');
    return;
  }
  if (pathname === '/redirect-to-http' || pathname.startsWith('/redirect-to-http/')) {
    const rest = pathname === '/redirect-to-http' ? '/HelloZip.zip' : pathname.slice('/redirect-to-http'.length);
    res.writeHead(302, { Location: 'http://127.0.0.1:' + String(port) + rest });
    res.end();
    return;
  }
  const target = path.resolve(root, '.' + pathname);
  if (target !== root && !target.startsWith(root + path.sep)) {
    sendText(res, 403, 'forbidden');
    return;
  }
  let info;
  try {
    info = statSync(target);
  } catch {
    sendText(res, 404, 'not found');
    return;
  }
  if (!info.isFile()) {
    sendText(res, 404, 'not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(info.size),
    'Cache-Control': 'no-store',
  });
  const stream = createReadStream(target);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

export async function startHttpsServer(options: HttpsServerOptions = {}): Promise<HttpsServerHandle> {
  const root = path.resolve(options.root ?? DEFAULT_FIXTURE_ROOT);
  const certFile = options.certFile ?? process.env.MUP_HTTPS_CERT ?? DEFAULT_CERT_FILE;
  const keyFile = options.keyFile ?? process.env.MUP_HTTPS_KEY ?? DEFAULT_KEY_FILE;
  const host = options.host ?? '127.0.0.1';
  const port = resolvePort(options.port);
  const credentials = { cert: readFileSync(certFile), key: readFileSync(keyFile) };
  let boundPort = port;
  const server = createServer(credentials, (req, res) => handleRequest(req, res, root, boundPort));

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => reject(err);
    server.once('error', onError);
    server.listen(port, host, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
  const address = server.address();
  if (typeof address === 'object' && address !== null) boundPort = address.port;
  const baseUrl = 'https://' + host + ':' + String(boundPort);

  return {
    port: boundPort,
    baseUrl,
    root,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err !== undefined && err !== null ? reject(err) : resolve()));
      }),
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

async function runCli(): Promise<void> {
  const argv = process.argv.slice(2);
  let port: number | undefined;
  let root: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--port') {
      i += 1;
      port = Number(argv[i] ?? '');
      continue;
    }
    if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
      continue;
    }
    if (arg === '--root') {
      i += 1;
      root = argv[i];
      continue;
    }
    if (arg.startsWith('--root=')) {
      root = arg.slice('--root='.length);
      continue;
    }
    if (!arg.startsWith('-')) {
      root = arg;
      continue;
    }
    throw new Error('unknown option ' + arg);
  }
  const handle = await startHttpsServer({ root, port });
  console.log('MUP_HTTPS_URL=' + handle.baseUrl);
  console.log('MUP_HTTPS_ROOT=' + handle.root);
  console.log('MUP_HTTPS_PORT=' + String(handle.port));
  const stop = (): void => {
    void handle.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (isMainModule()) {
  runCli().catch((err: unknown) => {
    process.stderr.write('https-server: ' + (err instanceof Error ? err.message : String(err)) + '\n');
    process.exit(1);
  });
}

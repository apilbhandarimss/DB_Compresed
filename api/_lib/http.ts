import type { IncomingMessage, ServerResponse } from 'node:http';

export interface ApiRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  url?: string;
  query?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

export interface ApiResponse {
  status: (code: number) => ApiResponse;
  json: (data: unknown) => void;
  setHeader: (name: string, value: string | string[]) => void;
  end: (chunk?: unknown) => void;
}

export function getHeader(req: ApiRequest, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0];
  return val;
}

export function getClientIp(req: ApiRequest): string {
  const xff = getHeader(req, 'x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = getHeader(req, 'x-real-ip');
  if (realIp) return realIp.trim();
  return req.socket?.remoteAddress || 'unknown';
}

export function applySecurityHeadersAndCors(req: ApiRequest, res: ApiResponse): boolean {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const origin = getHeader(req, 'origin');
  const host = getHeader(req, 'x-forwarded-host') || getHeader(req, 'host');
  const allowedList = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host;
    } catch {
      res.status(403).json({ error: 'INVALID_ORIGIN' });
      return false;
    }

    const isSameHost = Boolean(host && originHost === host);
    const isExplicitlyAllowed = allowedList.includes(origin);

    if (!isSameHost && !isExplicitlyAllowed) {
      res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED' });
      return false;
    }

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Vault-Passphrase, X-GitHub-Token',
    );
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return false;
  }

  return true;
}

export async function parseJsonBody<T>(req: ApiRequest, maxBytes: number = 32_768): Promise<T> {
  if (req.body && typeof req.body === 'object') {
    return req.body as T;
  }
  if (typeof req.body === 'string') {
    if (req.body.length > maxBytes) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    return JSON.parse(req.body) as T;
  }

  const stream = req as unknown as IncomingMessage;
  if (typeof stream.on !== 'function') {
    throw new Error('INVALID_BODY');
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  return new Promise<T>((resolve, reject) => {
    stream.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve((raw ? JSON.parse(raw) : {}) as T);
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    stream.on('error', (err) => reject(err));
  });
}

export function sendError(res: ApiResponse, statusCode: number, error: string, message: string): void {
  res.status(statusCode).json({ error, message });
}

export type ExpressCompatResponse = ServerResponse;

import crypto from 'node:crypto';

/**
 * Exact Twilio HMAC-SHA1 request signature computation and constant-time verifier.
 * Compatible with both Twilio HTTP POST webhooks (/twiml, /twiml/action)
 * and ConversationRelay WebSocket handshake requests (/ws).
 */
export function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string | undefined> = {}
): string {
  const keys = Object.keys(params)
    .filter((k) => params[k] !== undefined)
    .sort();
  let payload = url;
  for (const key of keys) {
    payload += `${key}${params[key] ?? ''}`;
  }
  return crypto.createHmac('sha1', authToken).update(payload, 'utf8').digest('base64');
}

export function validateTwilioSignature(
  authToken: string,
  providedSignature: string | undefined,
  url: string,
  params: Record<string, string | undefined> = {}
): boolean {
  if (!authToken || !providedSignature) {
    return false;
  }
  const expected = computeTwilioSignature(authToken, url, params);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(providedSignature.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Reconstructs the exact public URL behind reverse proxies (Render, ngrok, Cloud Run, ALB, Cloudflare)
 * for HTTP TwiML webhooks, ConversationRelay wss:// endpoints, and HMAC signature verification.
 */
export function reconstructPublicUrl(options: {
  publicBaseUrl?: string;
  headers: Record<string, string | string[] | undefined>;
  rawUrl: string;
  isWebSocket: boolean;
}): string {
  const { publicBaseUrl, headers, rawUrl, isWebSocket } = options;

  if (publicBaseUrl && publicBaseUrl.trim()) {
    const base = publicBaseUrl.trim().replace(/\/+$/, '');
    if (isWebSocket) {
      const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
      return `${wsBase}${rawUrl}`;
    }
    return `${base}${rawUrl}`;
  }

  const forwarded = parseRfc7239Forwarded(headers['forwarded']);
  const forwardedProto = (
    firstHeaderValue(headers['x-forwarded-proto']) ||
    forwarded.proto ||
    ''
  ).toLowerCase();
  const host =
    firstHeaderValue(headers['x-forwarded-host']) ||
    forwarded.host ||
    firstHeaderValue(headers['host']) ||
    '127.0.0.1';

  let scheme: string;
  if (isWebSocket) {
    scheme = forwardedProto === 'http' || forwardedProto === 'ws' ? 'ws' : 'wss';
  } else {
    scheme = forwardedProto === 'http' || forwardedProto === 'https' ? forwardedProto : 'https';
  }

  return `${scheme}://${host}${rawUrl}`;
}

export function isLoopbackHost(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const hostname = clean.includes(':') && !clean.includes('::') ? clean.split(':')[0] : clean;
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '0.0.0.0';
}

function parseRfc7239Forwarded(value: string | string[] | undefined): { proto: string; host: string } {
  const raw = firstHeaderValue(value);
  if (!raw) return { proto: '', host: '' };
  let proto = '';
  let host = '';
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (!k || rest.length === 0) continue;
    const key = k.trim().toLowerCase();
    const val = rest.join('=').trim().replace(/^"|"$/g, '');
    if (key === 'proto' && !proto) proto = val;
    if (key === 'host' && !host) host = val;
  }
  return { proto, host };
}

function firstHeaderValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return (value[0] || '').split(',')[0].trim();
  if (typeof value === 'string') return value.split(',')[0].trim();
  return '';
}

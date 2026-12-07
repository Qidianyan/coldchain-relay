/**
 * Zero-PCI & Zero-Secret Enforcement Guard for Twilio ConversationRelay `handoffData`.
 *
 * Twilio ConversationRelay explicitly prohibits transmitting PCI payment card data
 * (PAN, CVV/CVC, card expiry) or sensitive credentials inside `{ type: "end", handoffData }`.
 * This guard enforces a strict operational field allowlist plus defense-in-depth redaction.
 */

const ALLOWED_HANDOFF_KEYS = new Set([
  'reasonCode',
  'incidentId',
  'lotId',
  'measuredTempC',
  'mktCelsius',
  'remainingStabilityMin',
  'auditChainHead',
  'summary',
  'complianceProfile',
  'region'
]);

const CARD_CANDIDATE_RE = /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g;
const CVV_RE = /\b(?:cvv2?|cvc2?|cid|security\s*code)\s*(?:is\s*)?[:=#-]?\s*\d{3,4}\b/gi;
const EXPIRY_RE = /\b(?:exp(?:iry|iration)?|valid\s*thru)\s*[:=#-]?\s*(?:0[1-9]|1[0-2])\s*[\/\-]\s*(?:\d{2}|\d{4})\b/gi;
const TWILIO_SID_RE = /\b(?:AC|SK)[0-9a-fA-F]{32}\b/g;
const SECRET_KV_RE = /\b(?:auth[_\s-]?token|api[_\s-]?key|secret[_\s-]?key)\s*[:=]\s*[^\s,;]+/gi;
const SPOKEN_PIN_RE = /\b(?:pin|passcode)\s*(?:is\s*)?[:=#-]?\s*\d{4,6}\b/gi;

export function isLuhnValid(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function containsPciOrSecret(text: string): { violated: boolean; reasons: string[] } {
  const reasons = new Set<string>();

  for (const match of text.matchAll(CARD_CANDIDATE_RE)) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && isLuhnValid(digits)) {
      reasons.add('PCI_PAN_LUHN');
    }
  }

  if (CVV_RE.test(text)) reasons.add('PCI_CVV');
  CVV_RE.lastIndex = 0;

  if (EXPIRY_RE.test(text)) reasons.add('PCI_EXPIRY');
  EXPIRY_RE.lastIndex = 0;

  if (TWILIO_SID_RE.test(text)) reasons.add('TWILIO_CREDENTIAL_SID');
  TWILIO_SID_RE.lastIndex = 0;

  if (SECRET_KV_RE.test(text)) reasons.add('SECRET_TOKEN');
  SECRET_KV_RE.lastIndex = 0;

  if (SPOKEN_PIN_RE.test(text)) reasons.add('OPERATOR_PIN');
  SPOKEN_PIN_RE.lastIndex = 0;

  return {
    violated: reasons.size > 0,
    reasons: Array.from(reasons)
  };
}

export function redactPciAndSecrets(input: string): string {
  let out = input.replace(CARD_CANDIDATE_RE, (candidate) => {
    const digits = candidate.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && isLuhnValid(digits)) {
      return '[REDACTED_PCI]';
    }
    return candidate;
  });

  out = out.replace(CVV_RE, '[REDACTED_PCI]');
  out = out.replace(EXPIRY_RE, '[REDACTED_PCI]');
  out = out.replace(TWILIO_SID_RE, '[REDACTED_SECRET]');
  out = out.replace(SECRET_KV_RE, '[REDACTED_SECRET]');
  out = out.replace(SPOKEN_PIN_RE, '[REDACTED_PIN]');
  return out;
}

/**
 * Produces a strictly allowlisted, zero-PCI, size-bounded serialized JSON string
 * safe for Twilio ConversationRelay `{ type: "end", handoffData }`.
 */
export function sanitizeZeroPciHandoff(
  raw: Record<string, unknown>,
  maxBytes = 2048
): string {
  const safe: Record<string, string | number | boolean> = {};

  for (const [key, value] of Object.entries(raw)) {
    if (!ALLOWED_HANDOFF_KEYS.has(key)) continue;
    if (typeof value === 'string') {
      safe[key] = redactPciAndSecrets(value).trim();
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      safe[key] = value;
    } else if (typeof value === 'boolean') {
      safe[key] = value;
    }
  }

  let serialized = JSON.stringify(safe);
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes && typeof safe.summary === 'string') {
    safe.summary = safe.summary.slice(0, 240);
    serialized = JSON.stringify(safe);
  }

  const check = containsPciOrSecret(serialized);
  if (check.violated) {
    throw new Error(`Zero-PCI handoff invariant violated: ${check.reasons.join(', ')}`);
  }

  return serialized;
}

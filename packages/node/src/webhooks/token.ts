import { createHmac, timingSafeEqual } from 'node:crypto';

/** The base64url alphabet; no `.` appears in it, so `.` separates the token parts. */
function b64(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

function mac(payload: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(payload).digest();
}

/**
 * Sign a webhook token for `subject`: `subject.exp.sig`, with the subject and the
 * HMAC-SHA256 signature in base64url and `exp` the expiry in Unix seconds, empty
 * when the token does not expire. Send it as `Authorization: Bearer <token>`.
 *
 * @param options.expires_at - Expiry, in Unix seconds. Leave out for a token that never expires.
 */
export function signWebhookToolToken(subject: string, secret: string, options: { expires_at?: number } = {}): string {
  const exp = options.expires_at === undefined ? '' : String(Math.floor(options.expires_at));
  const payload = `${b64(subject)}.${exp}`;
  return `${payload}.${b64(mac(payload, secret))}`;
}

/**
 * Verify the `Authorization` header of a webhook request and return the subject it
 * carries, or null when the header is missing, malformed, tampered with or expired.
 *
 * @param secret - The secret, or several: a token signed with any of them is
 * accepted, for an overlap while the secret rotates.
 * @param now - The current time in milliseconds. The default is `Date.now()`.
 */
export function verifyWebhookToolToken(
  authorization: string | null | undefined,
  secret: string | readonly string[],
  now: number = Date.now()
): { subject: string } | null {
  if (!authorization) return null;
  const token = /^Bearer\s+(.+)$/i.exec(authorization.trim())?.[1];
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [subjectPart, exp, signature] = parts as [string, string, string];
  if (!subjectPart || !signature || !/^(\d+)?$/.test(exp)) return null;

  const given = Buffer.from(signature, 'base64url');
  const secrets = typeof secret === 'string' ? [secret] : secret;
  const signed = secrets.some((key) => {
    const expected = mac(`${subjectPart}.${exp}`, key);
    return key !== '' && given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!signed) return null;
  if (exp !== '' && Number(exp) * 1000 <= now) return null;

  return { subject: Buffer.from(subjectPart, 'base64url').toString('utf8') };
}

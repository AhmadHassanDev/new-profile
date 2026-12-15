// Server-side spam checks for the contact form. Bots post straight to /api/contact, skipping the page (and so the
// hidden "website" field), so the route also asks for a signed form token, a minimum fill time and a same-origin
// request, and drops messages that read like generated noise.
import { createHmac, timingSafeEqual } from "node:crypto";

/** A person can't open the page and send a message faster than this */
export const MIN_FILL_MS = 3000;
/** Tokens last a day; an older one is refreshed by the form and sent again */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

// CONTACT_SECRET if set; otherwise the Resend key, which only the server has
const secret = () => process.env.CONTACT_SECRET || process.env.RESEND_API_KEY || "dev-only-contact-secret";
const sign = (ts: string) => createHmac("sha256", secret()).update(`contact:${ts}`).digest("base64url");

/** A token stamped with the time the form was opened */
export function issueToken(now = Date.now()) {
  const ts = String(now);
  return `${ts}.${sign(ts)}`;
}

export type TokenCheck = "ok" | "missing" | "forged" | "fast" | "stale";

export function checkToken(token: unknown, now = Date.now()): TokenCheck {
  if (typeof token !== "string" || !token) return "missing";
  const [ts, mac] = token.split(".");
  if (!ts || !mac || !/^\d+$/.test(ts)) return "forged";
  const want = Buffer.from(sign(ts));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return "forged";
  const age = now - Number(ts);
  if (age < MIN_FILL_MS) return "fast";
  if (age > MAX_AGE_MS) return "stale";
  return "ok";
}

/** Browsers always send Origin on a POST from the page; scripts usually don't, or send someone else's */
export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Why a message reads like a bot's, or null. Kept narrow so real messages (Arabic included) always pass:
 * - a message with no spaces at all, like "qOxIKGDJOucXrbUN": every real message has at least two words
 * - a Gmail address split by three or more dots, like "z.iyi.d.o.v.e.j.18@gmail.com": Gmail ignores dots, so
 *   spammers use them to make one inbox look like thousands of senders
 */
export function spamReason({ email, message }: { email: string; message: string }): string | null {
  if (!/\s/.test(message.trim())) return "one-word message";
  const [local, domain] = email.toLowerCase().split("@");
  if ((domain === "gmail.com" || domain === "googlemail.com") && (local.match(/\./g)?.length ?? 0) >= 3) return "dotted gmail";
  return null;
}

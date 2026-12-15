import { connection } from "next/server";
import type { Lang } from "@/i18n/lang";
import { ui } from "@/i18n/ui";
import { type ContactMessage, validate } from "@/lib/contact";
import { checkToken, issueToken, sameOrigin, spamReason } from "@/lib/contact-guard";

// The form asks for a token when it opens; the POST must bring it back, signed and at least a few seconds old
export async function GET() {
  await connection(); // a new timestamp on every request, never prerendered
  return Response.json({ token: issueToken() }, { headers: { "Cache-Control": "no-store" } });
}

// Delivers contact form messages through Resend (https://resend.com). Needs RESEND_API_KEY;
// CONTACT_TO is the inbox and CONTACT_FROM a sender on a domain verified in Resend.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as
    | (Partial<ContactMessage> & { website?: string; lang?: string; token?: string })
    | null;
  // Replies in the language the form was filled in
  const lang: Lang = body?.lang === "ar" ? "ar" : "en";
  const say = ui(lang).form.errors;
  if (!body) return Response.json({ error: say.read }, { status: 400 });

  // Bots get a quiet "sent" so they don't learn which check caught them; the log says why for the Vercel logs
  const drop = (why: string) => {
    console.warn(`[contact] dropped: ${why}`);
    return Response.json({ ok: true });
  };

  // The hidden "website" field is only ever filled in by bots
  if (body.website) return drop("honeypot");
  // A script posting from anywhere but the site's own page
  if (!sameOrigin(request)) return drop("cross-origin");

  const token = checkToken(body.token);
  if (token === "forged") return drop("forged token");
  if (token === "fast") return drop("sent too fast");
  // A real visitor whose token didn't load or has expired: the form fetches a new one and asks them to send again
  if (token !== "ok") return Response.json({ error: say.retry, retry: true }, { status: 409 });

  const message: ContactMessage = {
    name: String(body.name ?? "").trim(),
    email: String(body.email ?? "").trim(),
    topic: String(body.topic ?? ""),
    message: String(body.message ?? "").trim(),
  };
  const errors = validate(message, lang);
  if (Object.keys(errors).length) return Response.json({ errors }, { status: 422 });

  const spam = spamReason(message);
  if (spam) return drop(spam);

  const key = process.env.RESEND_API_KEY;
  const to = process.env.CONTACT_TO;
  if (!key || !to) {
    return Response.json({ error: say.unset }, { status: 503 });
  }

  const sent = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.CONTACT_FROM ?? "Portfolio <onboarding@resend.dev>",
      to,
      reply_to: message.email,
      subject: `${lang === "ar" ? "[عربي] " : ""}${message.topic}: ${message.name}`,
      text: `${message.message}\n\n— ${message.name} <${message.email}>\nAbout: ${message.topic}\nLanguage: ${lang === "ar" ? "Arabic (/ar)" : "English"}`,
    }),
  }).catch(() => null);

  if (!sent?.ok) {
    return Response.json({ error: say.failed }, { status: 502 });
  }
  return Response.json({ ok: true });
}

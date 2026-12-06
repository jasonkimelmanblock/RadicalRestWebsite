// Minimal Stripe REST client (no SDK needed) plus webhook signature checking.
import { createHmac, timingSafeEqual } from "node:crypto";

const API = "https://api.stripe.com/v1";

function secretKey() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not configured");
  return key;
}

// Flatten a nested object into Stripe's form encoding: a[b][0][c]=value
function encode(obj, prefix, out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") encode(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export async function stripeRequest(method, path, params) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey()}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params ? encode(params).toString() : undefined,
  });
  const body = await res.json();
  if (!res.ok) {
    const msg = body?.error?.message || `Stripe request failed (${res.status})`;
    throw new Error(msg);
  }
  return body;
}

// Verify a Stripe-Signature header against the raw request body.
export function verifyWebhook(rawBody, header, secret, toleranceSeconds = 300) {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i), p.slice(i + 1)];
    }),
  );
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const signatures = header
    .split(",")
    .filter((p) => p.startsWith("v1="))
    .map((p) => p.slice(3));
  return signatures.some((sig) => {
    const a = Buffer.from(sig, "hex");
    const b = Buffer.from(expected, "hex");
    return a.length === b.length && timingSafeEqual(a, b);
  });
}

// Mark the registration behind a paid Checkout Session as confirmed. Safe to
// call repeatedly (from the return page and from the webhook). A registration
// an administrator has cancelled is never revived.
export async function confirmPaidSession(db, session) {
  if (!session || session.payment_status !== "paid") return null;
  const amount = Math.round((session.amount_total || 0) / 100);
  const rows = await db.sql`
    UPDATE registrations
    SET status = CASE WHEN status = 'cancelled' AND payment_status = 'abandoned' THEN 'confirmed'
                      WHEN status = 'cancelled' THEN status
                      ELSE 'confirmed' END,
        payment_status = 'paid',
        amount_paid = ${amount},
        paid_at = COALESCE(paid_at, now())
    WHERE stripe_session_id = ${session.id}
    RETURNING id, first_name, retreat, accommodation, status, amount_paid
  `;
  return rows[0] || null;
}

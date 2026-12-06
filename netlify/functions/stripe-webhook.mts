// POST /api/stripe-webhook
// Optional but recommended: confirms registrations even if the guest closes
// their browser before returning from Stripe, and releases holds when a
// Checkout Session expires unpaid. Requires STRIPE_WEBHOOK_SECRET (the signing
// secret of a Stripe webhook endpoint pointing at this URL, subscribed to
// checkout.session.completed and checkout.session.expired).
import type { Config } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { verifyWebhook, confirmPaidSession } from "../lib/stripe.mjs";

export default async (req: Request) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("Webhook not configured", { status: 503 });

  const raw = await req.text();
  if (!verifyWebhook(raw, req.headers.get("stripe-signature"), secret)) {
    return new Response("Invalid signature", { status: 400 });
  }

  const event = JSON.parse(raw);
  const session = event?.data?.object;
  const db = getDatabase();
  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      await confirmPaidSession(db, session);
    } else if (event.type === "checkout.session.expired") {
      await db.sql`
        UPDATE registrations
        SET status = 'cancelled', payment_status = 'abandoned'
        WHERE stripe_session_id = ${session.id} AND status = 'pending_payment'
      `;
    }
    return new Response("ok");
  } catch (err) {
    console.error("stripe webhook error", err);
    return new Response("Webhook handling failed", { status: 500 });
  }
};

export const config: Config = { path: "/api/stripe-webhook" };

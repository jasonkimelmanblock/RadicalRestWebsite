// Public registration + payment flow.
//
//   POST /api/checkout            -> validate the registration, hold the room,
//                                    and return a Stripe Checkout URL
//   GET  /api/checkout/confirm    -> ?session_id=… verify payment with Stripe
//                                    and confirm the registration
//   POST /api/checkout/release    -> { hold } guest backed out of payment;
//                                    release the room immediately
//
// A registration only becomes "confirmed" once Stripe reports the deposit as
// paid. Until then it is "pending_payment" and holds its room for a short
// window (see PENDING_HOLD_MINUTES) so two people can't pay for the same room.
import type { Config } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { randomUUID } from "node:crypto";
import {
  normalizeRegistration,
  insertRegistration,
  currentAvailability,
  DEPOSIT_PER_PARTICIPANT,
} from "../lib/registration.mjs";
import { unitsUsed } from "../lib/retreats.mjs";
import { stripeRequest, confirmPaidSession } from "../lib/stripe.mjs";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function readBody(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") || "";
  if (type.includes("application/json")) return (await req.json()) as Record<string, string>;
  const params = new URLSearchParams(await req.text());
  return Object.fromEntries(params.entries());
}

const RETURN_PATHS = ["/register", "/march19-21"];

async function startCheckout(req: Request) {
  const data = await readBody(req);
  if (data["bot-field"]) return json({ error: "Unable to process registration." }, 400);

  const { errors, values } = normalizeRegistration(data, { strict: true });
  if (errors.length) return json({ error: errors[0] }, 400);

  const db = getDatabase();

  // Re-check capacity on the server, counting confirmed bookings and active holds.
  const availability = await currentAvailability(db);
  const info = availability.byRetreat[values.retreat]?.[values.accommodation];
  const needed = unitsUsed(values.accommodation, values.occupancy, values.mattress);
  if (!info || info.available < needed) {
    return json(
      { error: "Sorry — that accommodation is no longer available for this date. Please choose another option." },
      409,
    );
  }

  const holdToken = randomUUID();
  const id = await insertRegistration(db, values, {
    status: "pending_payment",
    payment_status: "unpaid",
    source: "website",
    hold_token: holdToken,
  });

  const origin = new URL(req.url).origin;
  // Send guests back to the page they registered from (e.g. a private
  // date-specific registration link). Only known paths are allowed.
  const returnPath = RETURN_PATHS.includes(data.return_path) ? data.return_path : "/register";
  try {
    const session = await stripeRequest("POST", "/checkout/sessions", {
      mode: "payment",
      customer_email: values.email,
      client_reference_id: String(id),
      metadata: { registration_id: String(id), retreat: values.retreat },
      payment_intent_data: {
        description: `Radical Rest & Renewal deposit — ${values.retreat}`,
        metadata: { registration_id: String(id) },
      },
      line_items: [
        {
          quantity: values.occupancy,
          price_data: {
            currency: "usd",
            unit_amount: DEPOSIT_PER_PARTICIPANT * 100,
            product_data: {
              name: "Retreat deposit (per participant)",
              description: `${values.retreat} · ${values.accommodation}`,
            },
          },
        },
      ],
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
      success_url: `${origin}${returnPath}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}${returnPath}?checkout=cancelled&hold=${holdToken}`,
    });

    await db.sql`UPDATE registrations SET stripe_session_id = ${session.id} WHERE id = ${id}`;
    return json({ url: session.url });
  } catch (err) {
    console.error("stripe checkout creation failed", err);
    await db.sql`
      UPDATE registrations SET status = 'cancelled', payment_status = 'abandoned' WHERE id = ${id}
    `;
    return json({ error: "We couldn't start the payment. Please try again in a moment." }, 502);
  }
}

async function confirm(req: Request) {
  const sessionId = new URL(req.url).searchParams.get("session_id") || "";
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return json({ error: "Invalid session." }, 400);

  const session = await stripeRequest("GET", `/checkout/sessions/${sessionId}`);
  if (session.payment_status !== "paid") {
    return json({ paid: false, error: "Payment has not been completed." }, 402);
  }
  const db = getDatabase();
  const row = await confirmPaidSession(db, session);
  if (!row) return json({ error: "Registration not found." }, 404);
  return json({
    paid: true,
    registration: {
      id: row.id,
      first_name: row.first_name,
      retreat: row.retreat,
      accommodation: row.accommodation,
      amount_paid: row.amount_paid,
      status: row.status,
    },
  });
}

async function release(req: Request) {
  const { hold } = (await readBody(req)) as { hold?: string };
  if (!hold || !/^[0-9a-f-]{36}$/i.test(hold)) return json({ error: "Invalid hold." }, 400);
  const db = getDatabase();
  const rows = await db.sql`
    UPDATE registrations
    SET status = 'cancelled', payment_status = 'abandoned'
    WHERE hold_token = ${hold} AND status = 'pending_payment'
    RETURNING stripe_session_id
  `;
  const sessionId = rows[0]?.stripe_session_id;
  if (sessionId) {
    // Expire the Checkout Session so it can no longer be paid.
    await stripeRequest("POST", `/checkout/sessions/${sessionId}/expire`).catch((err) =>
      console.warn("could not expire checkout session", err),
    );
  }
  return json({ ok: true });
}

export default async (req: Request) => {
  const path = new URL(req.url).pathname.replace(/\/+$/, "");
  try {
    if (path === "/api/checkout" && req.method === "POST") return await startCheckout(req);
    if (path === "/api/checkout/confirm" && req.method === "GET") return await confirm(req);
    if (path === "/api/checkout/release" && req.method === "POST") return await release(req);
    return new Response("Not found", { status: 404 });
  } catch (err) {
    console.error("checkout error", err);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
};

export const config: Config = {
  path: ["/api/checkout", "/api/checkout/confirm", "/api/checkout/release"],
};

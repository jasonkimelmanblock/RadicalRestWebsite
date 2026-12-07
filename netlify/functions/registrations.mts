// Admin API for managing stored registrations.
//
//   GET    /api/registrations                 -> list every registration (all fields)
//   POST   /api/registrations                 -> add a registration manually (no Stripe payment)
//   PUT    /api/registrations/:id             -> edit one registration's fields
//   DELETE /api/registrations/:id             -> cancel one registration (frees its room)
//   DELETE /api/registrations/:id?permanent=1 -> permanently remove a cancelled registration
//
// The database is the source of truth for availability. Public registrations
// are created by /api/checkout and confirmed once Stripe reports payment;
// administrators can also add people directly here (e.g. paid by check, or
// complimentary places) and cancel or remove registrations.
//
// Cancelling sets status = 'cancelled' rather than deleting the row, so the
// record is preserved for reference; availability ignores cancelled rows, so
// the room becomes available immediately.
import type { Config, Context } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { createHash, timingSafeEqual } from "node:crypto";
import { normalizeRegistration, insertRegistration, updateRegistration, PENDING_HOLD_MINUTES } from "../lib/registration.mjs";

const ADMIN_PAYMENT_STATUSES = ["paid_offline", "unpaid", "complimentary"];

// Compare two secrets without leaking length/contents through timing. Hashing
// first lets timingSafeEqual operate on equal-length buffers.
function secretsMatch(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

// Returns null when the request is authorised, or a Response to send back.
function checkAuth(req: Request): Response | null {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) {
    return Response.json(
      {
        error:
          "Admin access is not configured. Set an ADMIN_PASSWORD environment variable for this site in the Netlify UI, then reload this page.",
      },
      { status: 503 },
    );
  }

  const header = req.headers.get("authorization") || "";
  const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!provided || !secretsMatch(provided, expected)) {
    return Response.json({ error: "Incorrect admin password." }, { status: 401 });
  }
  return null;
}

export default async (req: Request, context: Context) => {
  const denied = checkAuth(req);
  if (denied) return denied;

  const db = getDatabase();

  try {
    if (req.method === "GET") {
      const rows = await db.sql`
        SELECT id, retreat, accommodation, occupancy,
               first_name, last_name, email, phone,
               guest2_first_name, guest2_last_name, guest2_email, guest2_phone,
               guest3_first_name, guest3_last_name, guest3_email, guest3_phone,
               mattress, how_heard, notes, price, deposit,
               to_char(date_of_birth, 'YYYY-MM-DD') AS date_of_birth,
               emergency_contact_name, emergency_contact_phone,
               dietary_restrictions, accommodation_requests, medical_conditions,
               motivation, questions,
               commit_full_attendance, commit_tech_free, waiver_accepted, waiver_accepted_at,
               guest2_how_heard,
               to_char(guest2_date_of_birth, 'YYYY-MM-DD') AS guest2_date_of_birth,
               guest2_emergency_contact_name, guest2_emergency_contact_phone,
               guest2_dietary_restrictions, guest2_accommodation_requests, guest2_medical_conditions,
               guest2_motivation, guest2_questions,
               guest2_commit_full_attendance, guest2_commit_tech_free,
               guest2_waiver_accepted, guest2_waiver_accepted_at,
               status, payment_status, amount_paid, paid_at, source, created_at,
               (status = 'pending_payment' AND created_at > now() - make_interval(mins => ${PENDING_HOLD_MINUTES}::int)) AS hold_active
        FROM registrations
        ORDER BY created_at DESC, id DESC
      `;
      return Response.json(
        { registrations: rows },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (req.method === "POST") {
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return Response.json({ error: "Invalid request." }, { status: 400 });
      }
      const { errors, values } = normalizeRegistration(body, { strict: false });
      if (errors.length) return Response.json({ error: errors[0] }, { status: 400 });

      const paymentStatus = ADMIN_PAYMENT_STATUSES.includes(String(body.payment_status))
        ? String(body.payment_status)
        : "unpaid";
      const amountRaw = parseInt(String(body.amount_paid ?? ""), 10);
      const amountPaid = Number.isFinite(amountRaw) && amountRaw >= 0 ? amountRaw : null;

      const id = await insertRegistration(db, values, {
        status: "confirmed",
        payment_status: paymentStatus,
        amount_paid: amountPaid,
        paid_at: paymentStatus === "paid_offline" ? new Date().toISOString() : null,
        source: "admin",
      });
      return Response.json({ ok: true, id }, { status: 201 });
    }

    if (req.method === "PUT") {
      const id = Number(context.params?.id);
      if (!Number.isInteger(id) || id <= 0) {
        return Response.json({ error: "Invalid registration id." }, { status: 400 });
      }
      let body: Record<string, unknown>;
      try {
        body = (await req.json()) as Record<string, unknown>;
      } catch {
        return Response.json({ error: "Invalid request." }, { status: 400 });
      }
      const { errors, values } = normalizeRegistration(body, { strict: false });
      if (errors.length) return Response.json({ error: errors[0] }, { status: 400 });

      // Admins may set any of the offline payment statuses. Any other value
      // (e.g. a Stripe "paid" status they left untouched) keeps what's stored.
      const requested = String(body.payment_status ?? "");
      const paymentStatus = ADMIN_PAYMENT_STATUSES.includes(requested) ? requested : null;
      const amountRaw = String(body.amount_paid ?? "").trim();
      const amountNum = parseInt(amountRaw, 10);
      const amountPaid = amountRaw !== "" && Number.isFinite(amountNum) && amountNum >= 0 ? amountNum : null;

      const updated = await updateRegistration(db, id, values, {
        payment_status: paymentStatus,
        amount_paid: amountPaid,
      });
      if (!updated) {
        return Response.json({ error: "Registration not found." }, { status: 404 });
      }
      return Response.json({ ok: true, id });
    }

    if (req.method === "DELETE") {
      const id = Number(context.params?.id);
      if (!Number.isInteger(id) || id <= 0) {
        return Response.json({ error: "Invalid registration id." }, { status: 400 });
      }

      if (new URL(req.url).searchParams.get("permanent") === "1") {
        const removed = await db.sql`
          DELETE FROM registrations WHERE id = ${id} AND status = 'cancelled' RETURNING id
        `;
        if (removed.length === 0) {
          return Response.json(
            { error: "Only cancelled registrations can be permanently deleted." },
            { status: 404 },
          );
        }
        return Response.json({ ok: true, id });
      }

      const updated = await db.sql`
        UPDATE registrations
        SET status = 'cancelled'
        WHERE id = ${id} AND status <> 'cancelled'
        RETURNING id
      `;
      if (updated.length === 0) {
        return Response.json(
          { error: "Registration not found or already cancelled." },
          { status: 404 },
        );
      }
      return Response.json({ ok: true, id });
    }

    return new Response("Method not allowed", { status: 405 });
  } catch (err) {
    console.error("registrations admin error", err);
    return new Response("Failed to manage registrations", { status: 500 });
  }
};

export const config: Config = {
  path: ["/api/registrations", "/api/registrations/:id"],
};

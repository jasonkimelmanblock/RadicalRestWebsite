// GET /api/availability
// Returns live room availability for every retreat date, derived from the
// confirmed (paid) registrations plus any unpaid registrations that are still
// holding a room while the guest completes payment.
import type { Config } from "@netlify/functions";
import { getDatabase } from "@netlify/database";
import { currentAvailability } from "../lib/registration.mjs";

export default async () => {
  try {
    const payload = await currentAvailability(getDatabase());
    return Response.json(payload, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error("availability error", err);
    return new Response("Failed to load availability", { status: 500 });
  }
};

export const config: Config = {
  path: "/api/availability",
};

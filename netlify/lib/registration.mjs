// Shared helpers for turning submitted registration details into a database
// row, and for counting which rooms are currently taken. Used by the public
// Stripe checkout flow and by the admin "add registration" form.
import { ENSUITE, SHARED_SINGLE_BED, RETREATS, ACCOMMODATIONS, maxOccupancy, buildAvailability } from "./retreats.mjs";

export const DEPOSIT_PER_PARTICIPANT = 100; // USD

// How long an unpaid registration holds its room while the guest is on the
// Stripe payment page. Stripe Checkout sessions are created to expire after 31
// minutes, so the hold comfortably outlasts the session.
export const PENDING_HOLD_MINUTES = 40;

export function clean(value) {
  if (value == null) return null;
  const trimmed = String(value).trim();
  return trimmed === "" ? null : trimmed;
}

function toInt(value) {
  if (value == null || value === "") return null;
  const n = parseInt(String(value).replace(/[^0-9]/g, ""), 10);
  return Number.isFinite(n) ? n : null;
}

// Checkboxes only appear in a form submission when they were ticked; the admin
// form sends real booleans.
function checked(value) {
  if (typeof value === "boolean") return value;
  return value != null && String(value).trim() !== "" && String(value) !== "false";
}

function isoDate(value) {
  const v = clean(value);
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

const validEmail = (v) => !!v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

// Normalise raw input into column values. `strict` applies the full public
// registration rules; the admin form only needs the essentials.
export function normalizeRegistration(d, { strict }) {
  const errors = [];
  const retreat = clean(d.retreat);
  const accommodation = clean(d.accommodation);
  const firstName = clean(d.first_name);
  const lastName = clean(d.last_name);
  const email = clean(d.email);

  if (!firstName || !lastName) errors.push("First and last name are required.");
  if (!validEmail(email)) errors.push("A valid email address is required.");
  if (!retreat || (strict && !RETREATS.includes(retreat))) errors.push("Please choose a valid retreat date.");
  if (!accommodation || !ACCOMMODATIONS.some((a) => a.name === accommodation)) {
    errors.push("Please choose a valid accommodation.");
  }

  const requested = toInt(d.occupancy) || 1;
  const occupancy = Math.min(Math.max(requested, 1), maxOccupancy(accommodation));
  const mattress =
    accommodation === ENSUITE && occupancy === 1 ? SHARED_SINGLE_BED : clean(d.mattress);

  const guest = (n) => ({
    first: occupancy >= n ? clean(d[`guest${n}_first_name`]) : null,
    last: occupancy >= n ? clean(d[`guest${n}_last_name`]) : null,
    email: occupancy >= n ? clean(d[`guest${n}_email`]) : null,
    phone: occupancy >= n ? clean(d[`guest${n}_phone`]) : null,
  });
  const g2 = guest(2);
  const g3 = guest(3);
  const has2 = occupancy >= 2;
  const g2text = (field) => (has2 ? clean(d[`guest2_${field}`]) : null);
  const g2check = (field) => has2 && checked(d[`guest2_${field}`]);
  const guest2WaiverAccepted = has2 && (
    checked(d.guest2_waiver_accepted) ||
    (checked(d.guest2_waiver_read_understood) && checked(d.guest2_waiver_adult) &&
      checked(d.guest2_waiver_voluntary) && checked(d.guest2_waiver_maryland_law)));

  const waiverAccepted =
    checked(d.waiver_accepted) ||
    (checked(d.waiver_read_understood) && checked(d.waiver_adult) &&
      checked(d.waiver_voluntary) && checked(d.waiver_maryland_law));

  const values = {
    retreat, accommodation, occupancy,
    first_name: firstName, last_name: lastName, email, phone: clean(d.phone),
    guest2_first_name: g2.first, guest2_last_name: g2.last, guest2_email: g2.email, guest2_phone: g2.phone,
    guest3_first_name: g3.first, guest3_last_name: g3.last, guest3_email: g3.email, guest3_phone: g3.phone,
    mattress, how_heard: clean(d.how_heard), notes: clean(d.notes),
    date_of_birth: isoDate(d.date_of_birth),
    emergency_contact_name: clean(d.emergency_contact_name),
    emergency_contact_phone: clean(d.emergency_contact_phone),
    dietary_restrictions: clean(d.dietary_restrictions),
    accommodation_requests: clean(d.accommodation_requests),
    medical_conditions: clean(d.medical_conditions),
    motivation: clean(d.motivation),
    questions: clean(d.questions),
    commit_full_attendance: checked(d.commit_full_attendance),
    commit_tech_free: checked(d.commit_tech_free),
    waiver_accepted: waiverAccepted,
    guest2_how_heard: g2text("how_heard"),
    guest2_date_of_birth: has2 ? isoDate(d.guest2_date_of_birth) : null,
    guest2_emergency_contact_name: g2text("emergency_contact_name"),
    guest2_emergency_contact_phone: g2text("emergency_contact_phone"),
    guest2_dietary_restrictions: g2text("dietary_restrictions"),
    guest2_accommodation_requests: g2text("accommodation_requests"),
    guest2_medical_conditions: g2text("medical_conditions"),
    guest2_motivation: g2text("motivation"),
    guest2_questions: g2text("questions"),
    guest2_commit_full_attendance: g2check("commit_full_attendance"),
    guest2_commit_tech_free: g2check("commit_tech_free"),
    guest2_waiver_accepted: guest2WaiverAccepted,
    deposit: DEPOSIT_PER_PARTICIPANT * occupancy,
  };

  if (strict) {
    if (!values.phone) errors.push("A phone number is required.");
    if (occupancy >= 2 && (!g2.first || !g2.last || !validEmail(g2.email) || !g2.phone)) {
      errors.push("Please complete the second guest's details.");
    }
    if (has2) {
      if (!values.guest2_date_of_birth) errors.push("The second guest's date of birth is required.");
      if (!values.guest2_emergency_contact_name || !values.guest2_emergency_contact_phone) {
        errors.push("An emergency contact name and phone are required for the second guest.");
      }
      if (!values.guest2_commit_full_attendance || !values.guest2_commit_tech_free) {
        errors.push("Please confirm both retreat commitments for the second guest.");
      }
      if (!guest2WaiverAccepted) errors.push("The second guest must accept every waiver acknowledgment.");
    }
    if (occupancy >= 3 && (!g3.first || !g3.last || !validEmail(g3.email) || !g3.phone)) {
      errors.push("Please complete the third guest's details.");
    }
    if (!values.date_of_birth) errors.push("Date of birth is required.");
    if (!values.emergency_contact_name || !values.emergency_contact_phone) {
      errors.push("An emergency contact name and phone are required.");
    }
    if (!values.commit_full_attendance || !values.commit_tech_free) {
      errors.push("Please confirm both retreat commitments.");
    }
    if (!waiverAccepted) errors.push("Please accept every waiver acknowledgment.");
  }

  return { errors, values };
}

// Insert a normalised registration; returns the new row id.
export async function insertRegistration(db, v, extra) {
  const rows = await db.sql`
    INSERT INTO registrations (
      retreat, accommodation, occupancy,
      first_name, last_name, email, phone,
      guest2_first_name, guest2_last_name, guest2_email, guest2_phone,
      guest3_first_name, guest3_last_name, guest3_email, guest3_phone,
      mattress, how_heard, notes, price, deposit,
      date_of_birth, emergency_contact_name, emergency_contact_phone,
      dietary_restrictions, accommodation_requests, medical_conditions,
      motivation, questions,
      commit_full_attendance, commit_tech_free, waiver_accepted, waiver_accepted_at,
      guest2_how_heard, guest2_date_of_birth,
      guest2_emergency_contact_name, guest2_emergency_contact_phone,
      guest2_dietary_restrictions, guest2_accommodation_requests, guest2_medical_conditions,
      guest2_motivation, guest2_questions,
      guest2_commit_full_attendance, guest2_commit_tech_free,
      guest2_waiver_accepted, guest2_waiver_accepted_at,
      status, payment_status, amount_paid, paid_at, source, hold_token
    ) VALUES (
      ${v.retreat}, ${v.accommodation}, ${v.occupancy},
      ${v.first_name}, ${v.last_name}, ${v.email}, ${v.phone},
      ${v.guest2_first_name}, ${v.guest2_last_name}, ${v.guest2_email}, ${v.guest2_phone},
      ${v.guest3_first_name}, ${v.guest3_last_name}, ${v.guest3_email}, ${v.guest3_phone},
      ${v.mattress}, ${v.how_heard}, ${v.notes}, ${v.deposit}, ${v.deposit},
      ${v.date_of_birth}, ${v.emergency_contact_name}, ${v.emergency_contact_phone},
      ${v.dietary_restrictions}, ${v.accommodation_requests}, ${v.medical_conditions},
      ${v.motivation}, ${v.questions},
      ${v.commit_full_attendance}, ${v.commit_tech_free}, ${v.waiver_accepted},
      ${v.waiver_accepted ? new Date().toISOString() : null},
      ${v.guest2_how_heard}, ${v.guest2_date_of_birth},
      ${v.guest2_emergency_contact_name}, ${v.guest2_emergency_contact_phone},
      ${v.guest2_dietary_restrictions}, ${v.guest2_accommodation_requests}, ${v.guest2_medical_conditions},
      ${v.guest2_motivation}, ${v.guest2_questions},
      ${v.guest2_commit_full_attendance}, ${v.guest2_commit_tech_free},
      ${v.guest2_waiver_accepted},
      ${v.guest2_waiver_accepted ? new Date().toISOString() : null},
      ${extra.status}, ${extra.payment_status ?? null}, ${extra.amount_paid ?? null},
      ${extra.paid_at ?? null}, ${extra.source}, ${extra.hold_token ?? null}
    )
    RETURNING id
  `;
  return rows[0].id;
}

// Update an existing registration's details from normalised values. Booking
// status (confirmed / awaiting payment / cancelled), Stripe session data and
// timestamps are preserved. The deposit is only recalculated when the number
// of guests changes, so older records keep the deposit they were quoted.
// `pay.payment_status` of null leaves the stored payment status unchanged.
// Returns true when a row was updated.
export async function updateRegistration(db, id, v, pay) {
  const setPay = pay.payment_status != null;
  const rows = await db.sql`
    UPDATE registrations SET
      retreat = ${v.retreat}, accommodation = ${v.accommodation},
      deposit = CASE WHEN occupancy = ${v.occupancy}::int THEN deposit ELSE ${v.deposit}::int END,
      price = CASE WHEN occupancy = ${v.occupancy}::int THEN price ELSE ${v.deposit}::int END,
      occupancy = ${v.occupancy},
      first_name = ${v.first_name}, last_name = ${v.last_name}, email = ${v.email}, phone = ${v.phone},
      guest2_first_name = ${v.guest2_first_name}, guest2_last_name = ${v.guest2_last_name},
      guest2_email = ${v.guest2_email}, guest2_phone = ${v.guest2_phone},
      guest3_first_name = ${v.guest3_first_name}, guest3_last_name = ${v.guest3_last_name},
      guest3_email = ${v.guest3_email}, guest3_phone = ${v.guest3_phone},
      mattress = ${v.mattress}, how_heard = ${v.how_heard}, notes = ${v.notes},
      date_of_birth = ${v.date_of_birth},
      emergency_contact_name = ${v.emergency_contact_name},
      emergency_contact_phone = ${v.emergency_contact_phone},
      dietary_restrictions = ${v.dietary_restrictions},
      accommodation_requests = ${v.accommodation_requests},
      medical_conditions = ${v.medical_conditions},
      motivation = ${v.motivation}, questions = ${v.questions},
      commit_full_attendance = ${v.commit_full_attendance},
      commit_tech_free = ${v.commit_tech_free},
      waiver_accepted = ${v.waiver_accepted},
      waiver_accepted_at = CASE WHEN ${v.waiver_accepted}::boolean THEN COALESCE(waiver_accepted_at, now()) ELSE NULL END,
      guest2_how_heard = ${v.guest2_how_heard},
      guest2_date_of_birth = ${v.guest2_date_of_birth},
      guest2_emergency_contact_name = ${v.guest2_emergency_contact_name},
      guest2_emergency_contact_phone = ${v.guest2_emergency_contact_phone},
      guest2_dietary_restrictions = ${v.guest2_dietary_restrictions},
      guest2_accommodation_requests = ${v.guest2_accommodation_requests},
      guest2_medical_conditions = ${v.guest2_medical_conditions},
      guest2_motivation = ${v.guest2_motivation}, guest2_questions = ${v.guest2_questions},
      guest2_commit_full_attendance = ${v.guest2_commit_full_attendance},
      guest2_commit_tech_free = ${v.guest2_commit_tech_free},
      guest2_waiver_accepted = ${v.guest2_waiver_accepted},
      guest2_waiver_accepted_at = CASE WHEN ${v.guest2_waiver_accepted}::boolean THEN COALESCE(guest2_waiver_accepted_at, now()) ELSE NULL END,
      payment_status = CASE WHEN ${setPay}::boolean THEN ${pay.payment_status}::text ELSE payment_status END,
      paid_at = CASE
        WHEN ${setPay}::boolean AND ${pay.payment_status}::text = 'paid_offline' THEN COALESCE(paid_at, now())
        WHEN ${setPay}::boolean AND ${pay.payment_status}::text IN ('unpaid', 'complimentary') THEN NULL
        ELSE paid_at END,
      amount_paid = ${pay.amount_paid}
    WHERE id = ${id}
    RETURNING id
  `;
  return rows.length > 0;
}

// Rows that currently occupy a room: confirmed registrations plus unpaid ones
// that are still within their checkout hold window.
export async function takenCounts(db) {
  return db.sql`
    SELECT retreat, accommodation, occupancy, mattress, COUNT(*)::int AS taken
    FROM registrations
    WHERE status = 'confirmed'
       OR (status = 'pending_payment'
           AND created_at > now() - make_interval(mins => ${PENDING_HOLD_MINUTES}::int))
    GROUP BY retreat, accommodation, occupancy, mattress
  `;
}

export async function currentAvailability(db) {
  return buildAvailability(await takenCounts(db));
}

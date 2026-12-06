// Source of truth for retreat dates and per-accommodation room capacity.
// Mirrors the accommodation options offered in register.html. Availability is
// always derived from this capacity minus the number of confirmed
// registrations stored in the database.

export const RETREATS = [
  "July 31 – August 2, 2026",
  "October 9–11, 2026",
  "December 11–13, 2026",
  // Unlisted date: only offered through the private link /march19-21.
  "March 19–21, 2027",
  "May 21–23, 2027",
  "July 16–18, 2027",
  "Sept 3–5, 2027",
];

// How many units exist for each accommodation type, per retreat date.
//
// Most accommodations are booked one room / tent per registration regardless
// of whether one or two guests share it. The downstairs ensuite bedroom is
// different: it sleeps up to 3 guests and is tracked by bed. A single guest
// reserves one bed in a shared room; a booking for 2 or 3 guests takes the
// whole room.
export const ENSUITE = "Bedroom with ensuite bathroom";

export const ACCOMMODATIONS = [
  { name: ENSUITE, capacity: 3, unit: "bed" },
  { name: "Bedroom with shared bathroom", capacity: 4, unit: "room" },
  { name: "Glamping tent", capacity: 3, unit: "tent" },
];

// Maximum number of guests a single registration may include, per type.
export function maxOccupancy(accommodation) {
  return accommodation === ENSUITE ? 3 : 2;
}

// Bed choice recorded for a solo guest taking one bed in the shared ensuite.
export const SHARED_SINGLE_BED = "single bed (shared room)";

// How many units a single registration consumes. Ensuite bookings made before
// the room became shareable were whole-room bookings even with one guest, so
// only solo bookings explicitly marked as a shared single bed use one bed.
export function unitsUsed(accommodation, occupancy, mattress) {
  if (accommodation === ENSUITE) {
    return Number(occupancy) === 1 && mattress === SHARED_SINGLE_BED ? 1 : 3;
  }
  return 1;
}

// Build the availability payload the front-end expects:
//   { byRetreat: { "<retreat>": { "<accommodation>": { capacity, available, unit } } } }
// `counts` is a list of { retreat, accommodation, occupancy, mattress, taken } rows.
export function buildAvailability(counts) {
  const taken = new Map();
  for (const row of counts) {
    const key = `${row.retreat}\u0000${row.accommodation}`;
    const used = unitsUsed(row.accommodation, row.occupancy, row.mattress) * (Number(row.taken) || 0);
    taken.set(key, (taken.get(key) || 0) + used);
  }

  const byRetreat = {};
  for (const retreat of RETREATS) {
    byRetreat[retreat] = {};
    for (const accom of ACCOMMODATIONS) {
      const used = taken.get(`${retreat}\u0000${accom.name}`) || 0;
      const available = Math.max(0, accom.capacity - used);
      byRetreat[retreat][accom.name] = { capacity: accom.capacity, available, unit: accom.unit };
    }
  }
  return { byRetreat };
}

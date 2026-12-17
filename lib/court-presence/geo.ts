const EARTH_RADIUS_M = 6_371_000

export type LatLng = { lat: number; lng: number }

export type FencePolicy = "reject" | "flag"

export type FenceInput = {
  lat: number
  lng: number
  accuracyMeters: number
  centerLat: number
  centerLng: number
  radiusMeters: number
  accuracyMaxMeters: number
  outOfFence: FencePolicy
}

export type FenceResult =
  | { ok: true; distanceMeters: number; flagged: boolean; disposition: "accepted" | "flagged" }
  | { ok: false; code: "invalid_location" | "location_inaccurate" | "outside_geofence"; distanceMeters: number | null }

function finiteIn(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max
}

/** Great-circle distance in metres. Identical points are 0. */
export function haversineMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Server-side fence check. Accuracy is a quality gate, not an expansion of the radius:
 * a reading coarser than the court's threshold is refused before the distance is trusted.
 * A point outside the radius is rejected or flagged according to the court's policy.
 */
export function evaluateFence(input: FenceInput): FenceResult {
  const { lat, lng, accuracyMeters, centerLat, centerLng, radiusMeters, accuracyMaxMeters, outOfFence } = input
  if (!finiteIn(lat, -90, 90) || !finiteIn(lng, -180, 180) || !finiteIn(centerLat, -90, 90) || !finiteIn(centerLng, -180, 180)) {
    return { ok: false, code: "invalid_location", distanceMeters: null }
  }
  if (!Number.isFinite(accuracyMeters) || accuracyMeters <= 0 || !Number.isFinite(radiusMeters) || radiusMeters <= 0) {
    return { ok: false, code: "invalid_location", distanceMeters: null }
  }
  if (!Number.isFinite(accuracyMaxMeters) || accuracyMaxMeters <= 0) {
    return { ok: false, code: "invalid_location", distanceMeters: null }
  }
  if (accuracyMeters > accuracyMaxMeters) {
    return { ok: false, code: "location_inaccurate", distanceMeters: null }
  }
  const distanceMeters = haversineMeters({ lat, lng }, { lat: centerLat, lng: centerLng })
  if (distanceMeters <= radiusMeters) {
    return { ok: true, distanceMeters, flagged: false, disposition: "accepted" }
  }
  if (outOfFence === "flag") {
    return { ok: true, distanceMeters, flagged: true, disposition: "flagged" }
  }
  return { ok: false, code: "outside_geofence", distanceMeters }
}

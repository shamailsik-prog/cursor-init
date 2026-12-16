/** Firestore collections for Module 41 and L2.1. Named so the data-inventory scan sees them. */
export const COURT_GEOFENCES_COLLECTION = "court_geofences"
export const COURT_APPEARANCES_COLLECTION = "court_appearances"
export const COURT_ATTENDANCE_LOGS_COLLECTION = "court_attendance_logs"
export const COURT_ATTENDANCE_LOCATIONS_COLLECTION = "court_attendance_locations"
export const COURT_VISITS_COLLECTION = "court_visits"
export const COURT_OPEN_VISITS_COLLECTION = "court_open_visits"
export const COURT_PRESENCE_EVENTS_COLLECTION = "court_presence_events"

/** The open-visit pointer for one advocate at one court. The purge deletes it with the visit. */
export function openVisitDocId(firmId: string, advocateId: string, courtKey: string): string {
  return `${firmId}__${advocateId}__${courtKey}`
}

/** Product rule: this module does not send SMS and does not transmit anything to a court. */
export const COURT_PRESENCE_TRANSPORT = "none" as const

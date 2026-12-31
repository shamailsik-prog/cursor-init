import { Timestamp, type DocumentData } from "firebase-admin/firestore"
import { COURT_APPEARANCES_COLLECTION } from "@/lib/court-presence/collections"
import { pktDayEndMs, pktDayKey, pktDayStartMs } from "@/lib/court-presence/time"
import { adminDb } from "../../admin"
import type { Caller } from "../../p5/auth"
import { PAGE_LIMIT, SCAN_CAP, type AppearanceRow, type AppearancesPanel, type DashboardRole, type RosterPanel } from "./types"
import { foldMatterItem, storedLabel, type LabelCache, type MemberCache } from "./access"

function scheduledIso(row: DocumentData): string | null {
  return row.scheduledAt instanceof Timestamp ? row.scheduledAt.toDate().toISOString() : null
}

function appearanceOf(
  id: string,
  row: DocumentData,
  classification: AppearanceRow["classification"],
  callerUid: string
): AppearanceRow {
  return {
    appearanceId: id,
    matterId: String(row.matterId ?? ""),
    court: String(row.court ?? ""),
    bench: String(row.bench ?? ""),
    dayKey: String(row.dayKey ?? ""),
    scheduledAt: scheduledIso(row),
    briefHolderId: String(row.briefHolderId ?? ""),
    briefHolderInitials: String(row.briefHolderInitials ?? ""),
    classification,
    own: row.briefHolderId === callerUid,
  }
}

async function appearancesForDay(
  caller: Caller,
  dayKey: string,
  labels: LabelCache,
  members: MemberCache
): Promise<AppearancesPanel> {
  const start = Timestamp.fromMillis(pktDayStartMs(dayKey))
  const end = Timestamp.fromMillis(pktDayEndMs(dayKey))
  const snap = await adminDb()
    .collection(COURT_APPEARANCES_COLLECTION)
    .where("firmId", "==", caller.firmId)
    .where("scheduledAt", ">=", start)
    .where("scheduledAt", "<", end)
    .orderBy("scheduledAt", "asc")
    .limit(SCAN_CAP)
    .get()
  const items: AppearanceRow[] = []
  for (const doc of snap.docs) {
    const row = doc.data()
    const matterId = row.matterId
    if (typeof matterId !== "string" || matterId === "") continue
    const classification = await foldMatterItem(caller, matterId, storedLabel(row), labels, members)
    if (!classification) continue
    items.push(appearanceOf(doc.id, row, classification, caller.uid))
  }
  const truncated = snap.size >= SCAN_CAP || items.length > PAGE_LIMIT
  return { items: items.slice(0, PAGE_LIMIT), truncated, dayKey }
}

export async function loadToday(
  caller: Caller,
  nowMs: number,
  labels: LabelCache,
  members: MemberCache
): Promise<AppearancesPanel> {
  return appearancesForDay(caller, pktDayKey(nowMs), labels, members)
}

export async function loadTomorrow(
  caller: Caller,
  nowMs: number,
  labels: LabelCache,
  members: MemberCache
): Promise<AppearancesPanel> {
  const today = pktDayKey(nowMs)
  const tomorrow = pktDayKey(pktDayStartMs(today) + 24 * 60 * 60 * 1000)
  return appearancesForDay(caller, tomorrow, labels, members)
}

/** Partners and clerks: matters they may read. Associates: own appearances first. */
export async function loadRoster(
  caller: Caller,
  role: DashboardRole,
  nowMs: number,
  labels: LabelCache,
  members: MemberCache
): Promise<RosterPanel> {
  const today = await appearancesForDay(caller, pktDayKey(nowMs), labels, members)
  const items = [...today.items]
  if (role === "associate") {
    items.sort((a, b) => Number(b.own) - Number(a.own) || (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? "") || a.appearanceId.localeCompare(b.appearanceId))
  }
  return { items, truncated: today.truncated, dayKey: today.dayKey }
}

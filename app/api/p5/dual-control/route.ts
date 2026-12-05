import { NextResponse } from "next/server"
import { mintSecondActorApproval } from "@/platform/auth/secondActorApproval"
import { IdempotencyError, requireIdempotencyKey } from "@/platform/http/idempotency"
import { withSession, type HandlerSession } from "@/platform/http/withSession"
import { loadUserRecord, verifyBearerIdToken } from "@/platform/p5/session"

async function handlePost(request: Request, session: HandlerSession | null) {
  if (!session || session.mode !== "firebase") {
    return NextResponse.json(
      { error: "second actor approval requires a verified session", code: "second_actor_firebase_only" },
      { status: 403 }
    )
  }
  try {
    requireIdempotencyKey(request)
  } catch (err) {
    const message = err instanceof IdempotencyError ? err.message : "Idempotency-Key header required"
    return NextResponse.json({ error: message }, { status: 400 })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 })
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {}
  const result = await mintSecondActorApproval({
    firstUid: session.userId,
    firstFirmId: session.firmId,
    idToken: typeof record.idToken === "string" ? record.idToken : "",
    opId: typeof record.opId === "string" ? record.opId : "",
    step: typeof record.step === "string" ? record.step : "",
    verify: (token) => verifyBearerIdToken(token),
    loadUser: async (uid) => {
      const user = await loadUserRecord(uid, { preferRepository: true })
      if (!user) return null
      return {
        id: user.id,
        firmId: user.firmId,
        role: user.role,
        clearanceLevel: user.clearanceLevel,
        active: user.active,
      }
    },
  })
  if (!result.ok) {
    return NextResponse.json({ error: result.error, code: result.code }, { status: result.status })
  }
  return NextResponse.json(result.approval)
}

export async function POST(request: Request) {
  return withSession(request, handlePost)
}

import { describe, expect, it } from "vitest"
import { functionsApiBaseUrl } from "@/lib/console/functions-emulator-url"
import { listMattersViaFunctions, type FunctionsFetch } from "@/lib/console/functions-client"
import {
  HAS_AUTH_FIRESTORE_EMULATORS,
  requireAuthFirestoreEmulators,
} from "@/tests/helpers/emulator-require"
import { EMULATORS, mintIdToken, uniq } from "@/tests/helpers/emulator-auth"
import { functionsRouterFetch } from "@/tests/helpers/functions-router-fetch"

/**
 * Origin only. `callFunctionsApi` appends `/api/...`, and `functionsRouterFetch`
 * matches `url.pathname`. A path on this base would miss the route. Port 9 is
 * not a server; the injected router never dials it. `test:f02-console-auth`
 * sets the same value. Production still throws when no base URL is configured.
 */
const IN_PROCESS_FUNCTIONS_ORIGIN = "http://127.0.0.1:9"

requireAuthFirestoreEmulators("F02 console Functions client (in-process router)")

function recordingRouterFetch(seen: string[]): FunctionsFetch {
  return async (input, init) => {
    seen.push(input)
    return functionsRouterFetch(input, init)
  }
}

describe.skipIf(!HAS_AUTH_FIRESTORE_EMULATORS && !EMULATORS)(
  "F02: console Functions client authentication (in-process router)",
  () => {
    it("returns 200 with a list payload for a valid token and rejects missing, bad, and cross-firm tokens", async () => {
      const firmId = uniq("firm")
      const otherFirm = uniq("firm")
      const { token } = await mintIdToken({
        firmId,
        role: "partner",
        clearanceLevel: "privileged-restricted",
      })
      const auth = { idToken: token, firmId }
      const seen: string[] = []
      const fetchImpl = recordingRouterFetch(seen)

      expect(functionsApiBaseUrl()).toBe(IN_PROCESS_FUNCTIONS_ORIGIN)

      const ok = await listMattersViaFunctions(auth, { limit: 5 }, fetchImpl)
      expect(ok.status).toBe(200)
      expect(ok.body).toMatchObject({
        items: expect.any(Array),
      })

      const noToken = await listMattersViaFunctions(
        { idToken: null, firmId },
        { limit: 5 },
        fetchImpl
      )
      expect(noToken.status).toBe(401)
      expect(noToken.body).toMatchObject({ error: { code: "missing_token" } })

      const badToken = await listMattersViaFunctions(
        { idToken: "not-a-jwt", firmId },
        { limit: 5 },
        fetchImpl
      )
      expect(badToken.status).toBe(401)
      expect(badToken.body).toMatchObject({ error: { code: "invalid_token" } })

      const crossFirm = await listMattersViaFunctions(
        { idToken: token, firmId: otherFirm },
        { limit: 5 },
        fetchImpl
      )
      expect(crossFirm.status).toBe(403)
      expect(crossFirm.body).toMatchObject({ error: { code: "firm_mismatch" } })

      expect(seen).toHaveLength(4)
      for (const input of seen) {
        const url = new URL(input)
        expect(url.origin).toBe(IN_PROCESS_FUNCTIONS_ORIGIN)
        expect(url.pathname).toBe("/api/d1/matter/listMatters")
      }
    })
  }
)

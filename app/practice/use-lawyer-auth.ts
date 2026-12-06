"use client"

import { useMemo } from "react"
import { useConsoleAuth } from "@/app/console-auth-provider"
import type { LawyerAuth } from "@/app/practice/calls"

export function useLawyerAuth(): { auth: LawyerAuth; ready: boolean; signedIn: boolean } {
  const session = useConsoleAuth()
  const uid = session.user?.uid ?? ""
  const auth = useMemo<LawyerAuth>(
    () => ({
      idToken: session.idToken,
      firmId: session.firmId,
      uid,
    }),
    [session.idToken, session.firmId, uid]
  )
  return {
    auth,
    ready: !session.loading,
    signedIn: Boolean(session.idToken && session.user && session.firmId),
  }
}

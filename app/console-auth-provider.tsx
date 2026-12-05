"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from "firebase/auth"
import { firebaseWebAuth } from "@/lib/console/firebase-client"
import type { ConsoleAuthContext } from "@/lib/console/auth-headers"
import { resolveActingFirm, type ActingFirmSource } from "@/lib/console/acting-identity"
import { signInBlocksInitialLoad, signInNeedsLocalApply } from "@/lib/console/sign-in-transition"

type ConsoleAuthState = ConsoleAuthContext & {
  user: User | null
  loading: boolean
  error: string | null
  firmSource: ActingFirmSource
  signIn: (email: string, password: string) => Promise<void>
  signOutUser: () => Promise<void>
}

const ConsoleAuthContextReact = createContext<ConsoleAuthState | null>(null)

/**
 * Tenancy memberships, with no firm header and no firm query. The session gate
 * still requires a verified firm claim, so this returns a payload only when
 * the server chooses to. A refusal leaves the firm unset. It never guesses firmA.
 */
async function readTenancyMemberships(idToken: string, uid: string): Promise<unknown> {
  const params = new URLSearchParams({
    view: "memberships",
    actorId: uid,
    userId: uid,
    limit: "20",
    cursor: "0",
  })
  const res = await fetch(`/api/p5/tenancy?${params.toString()}`, {
    headers: { Authorization: `Bearer ${idToken}` },
  })
  if (!res.ok) return null
  return res.json()
}

export function ConsoleAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [idToken, setIdToken] = useState<string | null>(null)
  const [firmId, setFirmId] = useState("")
  const [firmSource, setFirmSource] = useState<ActingFirmSource>("none")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const applySignedInUser = useCallback(async (next: User) => {
    setUser(next)
    try {
      const tokenResult = await next.getIdTokenResult(true)
      let tenancy: unknown = null
      if (!tokenResult.claims.firmId || String(tokenResult.claims.firmId).trim() === "") {
        tenancy = await readTenancyMemberships(tokenResult.token, next.uid)
      }
      const acting = resolveActingFirm({
        claims: tokenResult.claims as Record<string, unknown>,
        tenancy,
      })
      setIdToken(tokenResult.token)
      setFirmId(acting.firmId ?? "")
      setFirmSource(acting.source)
    } catch {
      setIdToken(null)
      setFirmId("")
      setFirmSource("none")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const auth = firebaseWebAuth()
    return onAuthStateChanged(auth, (next) => {
      if (!next) {
        setUser(null)
        setIdToken(null)
        setFirmId("")
        setFirmSource("none")
        setLoading(false)
        return
      }
      void applySignedInUser(next)
    })
  }, [applySignedInUser])

  const signIn = useCallback(async (email: string, password: string) => {
    setError(null)
    const auth = firebaseWebAuth()
    const previousUid = auth.currentUser?.uid ?? null
    // Only the first sign-in replaces the shell with "checking". A switch
    // keeps the current session mounted so a failure can be shown on it.
    if (signInBlocksInitialLoad(previousUid)) setLoading(true)
    try {
      const credential = await signInWithEmailAndPassword(auth, email, password)
      if (signInNeedsLocalApply(previousUid, credential.user.uid)) {
        await applySignedInUser(credential.user)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed")
      setLoading(false)
      throw err
    }
  }, [applySignedInUser])

  const signOutUser = useCallback(async () => {
    setError(null)
    await signOut(firebaseWebAuth())
    setIdToken(null)
    setFirmId("")
    setFirmSource("none")
  }, [])

  const value = useMemo<ConsoleAuthState>(
    () => ({
      user,
      idToken,
      firmId,
      firmSource,
      loading,
      error,
      signIn,
      signOutUser,
    }),
    [user, idToken, firmId, firmSource, loading, error, signIn, signOutUser]
  )

  return (
    <ConsoleAuthContextReact.Provider value={value}>{children}</ConsoleAuthContextReact.Provider>
  )
}

export function useConsoleAuth(): ConsoleAuthState {
  const ctx = useContext(ConsoleAuthContextReact)
  if (!ctx) {
    throw new Error("useConsoleAuth must be used within ConsoleAuthProvider")
  }
  return ctx
}

"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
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
import { createFlowHolds } from "@/lib/console/flow-holds"
import { publishLiveSession, readLiveSession, registerLiveBearerRefresher, type LiveSessionSnapshot } from "@/lib/console/live-session"
import { sessionIsConsistent, shouldCommitSession } from "@/lib/console/session-consistency"
import { signInBlocksInitialLoad, signInNeedsLocalApply } from "@/lib/console/sign-in-transition"

type AppliedSession = {
  user: User | null
  idToken: string | null
  firmId: string
  firmSource: ActingFirmSource
}

const EMPTY_SESSION: AppliedSession = {
  user: null,
  idToken: null,
  firmId: "",
  firmSource: "none",
}

type ConsoleAuthState = ConsoleAuthContext & {
  user: User | null
  loading: boolean
  /** False while a token refresh is in flight or the bearer uid is not the shown uid. */
  sessionConsistent: boolean
  error: string | null
  firmSource: ActingFirmSource
  signIn: (email: string, password: string) => Promise<void>
  signOutUser: () => Promise<void>
  /** True while an /ops step is in flight. Switch and sign-out stay disabled. */
  flowBusy: boolean
  acquireFlow: () => number
  releaseFlow: (token: number) => void
}

const FLOW_HELD = "A step is still running. Wait for it to finish before changing session."

function liveSnapshot(generation: number, session: AppliedSession, refreshing: boolean): LiveSessionSnapshot {
  return {
    generation,
    uid: session.user?.uid ?? "",
    idToken: session.idToken,
    firmId: session.firmId,
    consistent: !refreshing && sessionIsConsistent(session.user?.uid, session.idToken),
  }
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
  const [session, setSession] = useState<AppliedSession>(EMPTY_SESSION)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [flowBusy, setFlowHeld] = useState(false)
  const generation = useRef(0)
  const holds = useRef(createFlowHolds())
  const acquireFlow = useCallback(() => {
    const token = holds.current.acquire()
    setFlowHeld(holds.current.busy)
    return token
  }, [])
  const releaseFlow = useCallback((token: number) => {
    holds.current.release(token)
    setFlowHeld(holds.current.busy)
    if (!holds.current.busy) setError((current) => (current === FLOW_HELD ? null : current))
  }, [])

  const applySignedInUser = useCallback(async (next: User) => {
    const gen = ++generation.current
    // Drop the generation before the token returns so an in-flight step
    // cannot send another call as the user it started with.
    publishLiveSession({ generation: gen, uid: "", idToken: null, firmId: "", consistent: false })
    // Keep the previous user and bearer on screen. Buttons go quiet until
    // this refresh commits, or a newer one replaces it.
    setRefreshing(true)
    const stillCurrent = () =>
      shouldCommitSession({
        generation: gen,
        currentGeneration: generation.current,
        currentUid: firebaseWebAuth().currentUser?.uid ?? null,
        resultUid: next.uid,
      })
    try {
      const tokenResult = await next.getIdTokenResult(true)
      if (!stillCurrent()) return
      let tenancy: unknown = null
      if (!tokenResult.claims.firmId || String(tokenResult.claims.firmId).trim() === "") {
        tenancy = await readTenancyMemberships(tokenResult.token, next.uid)
      }
      if (!stillCurrent()) return
      const acting = resolveActingFirm({
        claims: tokenResult.claims as Record<string, unknown>,
        tenancy,
      })
      const committed: AppliedSession = {
        user: next,
        idToken: tokenResult.token,
        firmId: acting.firmId ?? "",
        firmSource: acting.source,
      }
      publishLiveSession(liveSnapshot(gen, committed, false))
      setSession(committed)
      setRefreshing(false)
    } catch {
      if (gen !== generation.current) return
      publishLiveSession(liveSnapshot(gen, EMPTY_SESSION, false))
      setSession(EMPTY_SESSION)
      setRefreshing(false)
    } finally {
      if (gen === generation.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    registerLiveBearerRefresher(async () => {
      const auth = firebaseWebAuth()
      const user = auth.currentUser
      const before = readLiveSession()
      if (!user || !before.uid || user.uid !== before.uid) return null
      const token = await user.getIdToken(true)
      const after = readLiveSession()
      if (after.generation !== before.generation || after.uid !== user.uid || auth.currentUser?.uid !== user.uid) {
        return null
      }
      publishLiveSession({ ...after, idToken: token })
      setSession((current) => (current.user?.uid === user.uid ? { ...current, idToken: token } : current))
      return token
    })
    return () => registerLiveBearerRefresher(null)
  }, [])

  useEffect(() => {
    const auth = firebaseWebAuth()
    return onAuthStateChanged(auth, (next) => {
      if (!next) {
        generation.current += 1
        publishLiveSession(liveSnapshot(generation.current, EMPTY_SESSION, false))
        setSession(EMPTY_SESSION)
        setRefreshing(false)
        setLoading(false)
        return
      }
      void applySignedInUser(next)
    })
  }, [applySignedInUser])

  const signIn = useCallback(async (email: string, password: string) => {
    if (flowBusy) {
      setError(FLOW_HELD)
      return
    }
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
      setRefreshing(false)
      throw err
    }
  }, [applySignedInUser, flowBusy])

  const signOutUser = useCallback(async () => {
    if (flowBusy) {
      setError(FLOW_HELD)
      return
    }
    setError(null)
    generation.current += 1
    publishLiveSession(liveSnapshot(generation.current, EMPTY_SESSION, false))
    setRefreshing(false)
    setSession(EMPTY_SESSION)
    await signOut(firebaseWebAuth())
  }, [flowBusy])

  const sessionConsistent =
    !refreshing && sessionIsConsistent(session.user?.uid, session.idToken)

  const value = useMemo<ConsoleAuthState>(
    () => ({
      user: session.user,
      idToken: session.idToken,
      firmId: session.firmId,
      firmSource: session.firmSource,
      loading,
      sessionConsistent,
      error,
      signIn,
      signOutUser,
      flowBusy,
      acquireFlow,
      releaseFlow,
    }),
    [session, loading, sessionConsistent, error, signIn, signOutUser, flowBusy, acquireFlow, releaseFlow]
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

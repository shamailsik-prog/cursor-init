import { initializeApp, getApps, type FirebaseApp } from "firebase/app"
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword, signOut, type Auth } from "firebase/auth"
import { collideTrackedRun } from "@/lib/console/live-session"
import {
  FirebaseWebConfigError,
  resolveFirebaseWebConfig,
} from "@/lib/console/firebase-web-config"

/**
 * Read each variable as its own member so the client bundle inlines
 * NEXT_PUBLIC_* and NODE_ENV. Passing `process.env` through would not.
 * Server-only names are referenced so a server render can compare them.
 * They are not NEXT_PUBLIC_, so the browser bundle does not receive them.
 */
function firebaseWebEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST: process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST,
    VERCEL: process.env.VERCEL,
    VERCEL_ENV: process.env.VERCEL_ENV,
    K_SERVICE: process.env.K_SERVICE,
    FUNCTION_TARGET: process.env.FUNCTION_TARGET,
    FIREBASE_CONFIG: process.env.FIREBASE_CONFIG,
    GAE_SERVICE: process.env.GAE_SERVICE,
    FIREBASE_AUTH_EMULATOR_HOST: process.env.FIREBASE_AUTH_EMULATOR_HOST,
    FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID,
    GOOGLE_CLOUD_PROJECT: process.env.GOOGLE_CLOUD_PROJECT,
    GCLOUD_PROJECT: process.env.GCLOUD_PROJECT,
  }
}

export function firebaseWebApp(): FirebaseApp {
  const config = resolveFirebaseWebConfig(firebaseWebEnv())
  const existing = getApps().find((app) => app.name === "[DEFAULT]")
  if (existing) {
    if (existing.options.projectId !== config.projectId) throw new FirebaseWebConfigError("mismatch")
    return existing
  }
  return initializeApp({
    projectId: config.projectId,
    apiKey: config.apiKey,
  })
}

let authEmulatorConnected = false

export function firebaseAuthEmulatorHost(): string {
  return (
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST?.trim() ||
    (typeof window !== "undefined"
      ? (window as unknown as { __FIREBASE_AUTH_EMULATOR_HOST__?: string }).__FIREBASE_AUTH_EMULATOR_HOST__
      : "") ||
    ""
  )
}

export function namedFirebaseApp(name: string): FirebaseApp {
  const config = resolveFirebaseWebConfig(firebaseWebEnv())
  const existing = getApps().find((app) => app.name === name)
  if (existing) {
    if (existing.options.projectId !== config.projectId) throw new FirebaseWebConfigError("mismatch")
    return existing
  }
  return initializeApp({ projectId: config.projectId, apiKey: config.apiKey }, name)
}

export function firebaseWebAuth(): Auth {
  const auth = getAuth(firebaseWebApp())
  const host = firebaseAuthEmulatorHost()
  if (host && !authEmulatorConnected) {
    connectAuthEmulator(auth, `http://${host}`, { disableWarnings: true })
    authEmulatorConnected = true
  }
  // Dev/emulator only. The in-flight spec changes the Firebase user while a
  // step is busy. signIn itself refuses that, so the per-call guard is what
  // stops the next write. Production builds do not set the emulator host.
  if (typeof window !== "undefined" && process.env.NODE_ENV !== "production" && host) {
    const bridge = window as unknown as {
      __sikanderE2eSession?: {
        signIn: (email: string, password: string) => Promise<unknown>
        signOut: () => Promise<void>
        collideRun: (uid: string) => boolean
      }
    }
    bridge.__sikanderE2eSession = {
      signIn: (email, password) => signInWithEmailAndPassword(auth, email, password),
      signOut: () => signOut(auth),
      collideRun: (uid) => collideTrackedRun(uid),
    }
  }
  return auth
}

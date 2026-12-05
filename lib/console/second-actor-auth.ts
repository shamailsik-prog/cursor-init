import { deleteApp } from "firebase/app"
import { connectAuthEmulator, initializeAuth, inMemoryPersistence, signOut, type Auth } from "firebase/auth"
import { firebaseAuthEmulatorHost, namedFirebaseApp } from "@/lib/console/firebase-client"

const APP_NAME = "second-actor"
let auth: Auth | null = null

/**
 * A named Firebase app with memory persistence. It never writes a refresh
 * token to IndexedDB or localStorage, and it is deleted after each exchange.
 */
export function secondActorAuth(): Auth {
  if (auth) return auth
  const created = initializeAuth(namedFirebaseApp(APP_NAME), { persistence: inMemoryPersistence })
  const host = firebaseAuthEmulatorHost()
  if (host) connectAuthEmulator(created, `http://${host}`, { disableWarnings: true })
  auth = created
  return created
}

export async function discardSecondActorAuth(): Promise<void> {
  const current = auth
  auth = null
  if (!current) return
  try {
    await signOut(current)
  } catch {
    /* already signed out */
  }
  try {
    await deleteApp(current.app)
  } catch {
    /* app already deleted */
  }
}

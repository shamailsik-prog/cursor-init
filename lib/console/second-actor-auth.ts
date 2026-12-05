import { connectAuthEmulator, getAuth, type Auth } from "firebase/auth"
import { firebaseAuthEmulatorHost, namedFirebaseApp } from "@/lib/console/firebase-client"

const APP_NAME = "second-actor"
let emulatorConnected = false

/** A second Firebase app, so this sign-in does not replace the console session. */
export function secondActorAuth(): Auth {
  const auth = getAuth(namedFirebaseApp(APP_NAME))
  const host = firebaseAuthEmulatorHost()
  if (host && !emulatorConnected) {
    connectAuthEmulator(auth, `http://${host}`, { disableWarnings: true })
    emulatorConnected = true
  }
  return auth
}

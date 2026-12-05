import { signInWithEmailAndPassword, signOut, type Auth } from "firebase/auth"
import { collideTrackedRun } from "@/lib/console/live-session"

/**
 * Dev/emulator only. firebase-client loads this behind NODE_ENV !== "production"
 * so a production bundle, including its source maps, does not contain the bridge.
 */
export function installE2eSessionBridge(auth: Auth): void {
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

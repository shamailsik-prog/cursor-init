/**
 * A project-mode marker is authorised against the named project.
 * The mode comes from the marker file. An emulator host in the environment
 * does not switch that read onto a local emulator.
 */
export const EMULATOR_HOST_ENV_NAMES = [
  "FIRESTORE_EMULATOR_HOST",
  "FIREBASE_AUTH_EMULATOR_HOST",
  "FIREBASE_STORAGE_EMULATOR_HOST",
] as const

export function emulatorHostSet(env: NodeJS.ProcessEnv = process.env): boolean {
  return EMULATOR_HOST_ENV_NAMES.some((name) => {
    const value = env[name]
    return typeof value === "string" && value.trim().length > 0
  })
}

/** Call before any Firestore read that would authorise a project-mode marker. */
export function assertProjectMarkerOfflineFromEmulator(env: NodeJS.ProcessEnv = process.env): void {
  if (emulatorHostSet(env)) {
    throw new Error("refuses a project marker while an emulator host is set")
  }
}

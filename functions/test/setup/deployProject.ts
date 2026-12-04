import { gcpProjectIdForDeployProfile } from "../../src/deployManifestProfile"

function firebaseConfigProjectId(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined
  try {
    const parsed = JSON.parse(raw) as { projectId?: unknown }
    if (typeof parsed.projectId === "string" && parsed.projectId.trim()) return parsed.projectId.trim()
  } catch {
    return undefined
  }
  return undefined
}

/**
 * Function modules bake the runtime service account when they load and throw
 * when no project is available. Fill a missing project from a known deploy
 * profile, otherwise the emulator project. Do not overwrite a project the
 * caller or the emulator already set: a profile that disagrees with it must
 * still throw.
 */
export function ensureDeployProjectForTests(): void {
  if (
    process.env.GCLOUD_PROJECT?.trim() ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
    firebaseConfigProjectId(process.env.FIREBASE_CONFIG)
  ) {
    return
  }
  const profile = process.env.SIKANDER_DEPLOY_PROFILE?.trim()
  const mapped = profile ? gcpProjectIdForDeployProfile(profile) : undefined
  process.env.GCLOUD_PROJECT = mapped || "demo-sikander"
}

ensureDeployProjectForTests()

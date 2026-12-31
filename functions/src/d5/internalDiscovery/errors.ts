import { HttpError } from "../../http/errors"
import { notFound } from "../compendium/access"

/** Maps draft-loader 403 (not_member, clearance, …) to 404 so existence does not leak on reuse. */
export function refuseArtifactExistenceLeak(err: unknown): never {
  if (err instanceof HttpError) {
    if (err.status === 503) throw err
    if (err.status === 403) throw notFound()
    throw err
  }
  throw notFound()
}
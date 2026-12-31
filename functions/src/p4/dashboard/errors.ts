import { HttpError } from "../../http/errors"

export const notFound = () => new HttpError(404, "not_found")

/** Access refusals are 404 so existence is not leaked. 503 stays 503. */
export function refuseAccess(err: unknown): never {
  if (err instanceof HttpError) {
    if (err.status === 503) throw err
    if (err.status === 403) throw notFound()
    throw err
  }
  throw notFound()
}

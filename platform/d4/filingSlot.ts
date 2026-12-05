import { PublicError } from "@/platform/http/publicError"

/** A second live package for the same draft version. 409, not a generic refusal. */
export class PackageAlreadyOpenError extends PublicError {
  readonly code = "package_already_open"
  readonly httpStatus = 409

  constructor() {
    super("a live filing package already exists for this draft version", "package_already_open")
    this.name = "PackageAlreadyOpenError"
  }
}

export function filingSlotId(draftId: string, version: number): string {
  return `${draftId}_${version}`
}

export function isLiveFilingStatus(status: unknown): boolean {
  return status === "pending_partner_approval" || status === "approved"
}

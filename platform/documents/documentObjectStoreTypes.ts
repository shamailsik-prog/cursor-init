import { brandClientError } from "@/platform/http/clientErrorBrand"

/**
 * Selects one fixed client sentence. The Error message stays off the wire.
 * The literals live here, outside the vault modules the mutation floor instruments,
 * so a client sentence is chosen by code and the thrown text is never the selector.
 */
export const VAULT_CODE = {
  keyMissing: "vault_key_missing",
  keyMalformed: "vault_key_malformed",
  rootMissing: "vault_root_missing",
  backendUnsupported: "vault_backend_unsupported",
  s3Unconfigured: "vault_s3_unconfigured",
  s3Endpoint: "vault_s3_endpoint",
  s3Bucket: "vault_s3_bucket",
  s3Region: "vault_s3_region",
  s3Setting: "vault_s3_setting",
} as const

export type VaultConfigurationCode = (typeof VAULT_CODE)[keyof typeof VAULT_CODE]

export class DocumentObjectConfigurationError extends Error {
  declare readonly vaultCode: VaultConfigurationCode | "vault_unspecified"

  constructor(message: string, vaultCode: VaultConfigurationCode | "vault_unspecified" = "vault_unspecified") {
    super(message)
    this.name = "DocumentObjectConfigurationError"
    Object.defineProperty(this, "vaultCode", { value: vaultCode })
    brandClientError(this)
  }
}

export type DocumentObjectStoreOperation = "put" | "get" | "delete" | "list"

/**
 * A failed object-store call, reduced to facts this process owns: the operation, the HTTP status,
 * an S3 error code only when it is well formed, and how the call failed. It never carries the
 * underlying SDK error (no `cause`), so request headers, the SigV4 signature and the endpoint's
 * own error text cannot reach a log line through it.
 */
export class DocumentObjectStoreError extends Error {
  constructor(
    readonly operation: DocumentObjectStoreOperation,
    readonly failure: "http" | "timeout" | "network" | "integrity",
    readonly httpStatus: number | null,
    readonly s3Code: string | null,
    message: string
  ) {
    super(message)
    this.name = "DocumentObjectStoreError"
  }
}

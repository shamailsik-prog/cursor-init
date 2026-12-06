/**
 * Document `contentHash` is sha256 of the firm id followed by the file bytes
 * (`hashKey`: update(firmId) then update(bytes)). It is not sha256 of the bytes alone.
 * The export envelope `hashAlg` stays sha256 of the canonical JSON with `contentHash` left out.
 */
export const DOCUMENT_CONTENT_HASH_ALG = "sha256-firmId-then-bytes"

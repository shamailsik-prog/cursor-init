import { HttpError } from "../../http/errors"
import type { CallAudit } from "../../p5/audit"
import type { Session } from "../../p5/auth"
import type { Data } from "../../p5/common"

export async function getSimilarMattersHandler(_session: Session, _data: Data, _audit: CallAudit): Promise<never> {
  throw new HttpError(501, "not_implemented")
}
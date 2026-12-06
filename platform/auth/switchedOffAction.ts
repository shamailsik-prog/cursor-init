/**
 * Dual-control steps that mint a second-actor ticket are filings governance
 * actions. While LEGACY_GOVERNANCE_CHAINS is off they are switched off, and a
 * ticket must not be issued for them.
 */
import { isFeatureEnabled, type FeatureFlag } from "@/platform/flags/featureFlags"
import { isMintedDualControlStep } from "@/platform/auth/secondActorBinding"

export function switchedOffFlagForAction(step: string, firmId?: string): FeatureFlag | null {
  if (!isMintedDualControlStep(step)) return null
  if (isFeatureEnabled("LEGACY_GOVERNANCE_CHAINS", firmId)) return null
  return "LEGACY_GOVERNANCE_CHAINS"
}

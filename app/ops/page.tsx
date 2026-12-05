"use client"

import { ConsoleAuthBanner } from "@/app/console-auth-banner"
import { ConsoleAuthProvider, useConsoleAuth } from "@/app/console-auth-provider"
import { OperatorAuditConsole } from "@/app/ops/operator-audit-console"
import { SecondActorDialog } from "@/app/second-actor-dialog"

function OpsConsole() {
  return <OperatorAuditConsole key={useConsoleAuth().user?.uid ?? "signed-out"} />
}
export default function OpsPage() {
  return (
    <ConsoleAuthProvider>
      <ConsoleAuthBanner />
      <SecondActorDialog />
      <OpsConsole />
    </ConsoleAuthProvider>
  )
}

"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useConsoleAuth } from "@/app/console-auth-provider"

/**
 * The only actor the console may send is the signed-in Firebase user.
 * A second reviewer or clerk is a session switch: sign in as that person.
 * There is no free-text actor id. This file lives outside app/ops because
 * that folder is a frozen quarantine (F41) and cannot take a new source file.
 */
export function SessionActorPanel() {
  const auth = useConsoleAuth()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [switchError, setSwitchError] = useState<string | null>(null)

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        Calls use this signed-in session. To act as a second reviewer or a clerk, switch the
        session. The server rejects any other actor id.
      </p>
      <dl className="grid gap-3 md:grid-cols-2">
        <div>
          <dt className="mb-1 text-xs tracking-wide uppercase">Signed-in actor</dt>
          <dd className="font-mono text-sm" data-testid="ops-acting-uid">
            {auth.user?.uid}
          </dd>
        </div>
        <div>
          <dt className="mb-1 text-xs tracking-wide uppercase">Firm from session</dt>
          <dd className="font-mono text-sm" data-testid="ops-acting-firm">
            {auth.firmId}
            {auth.firmSource === "claims" ? " (verified claim)" : null}
            {auth.firmSource === "memberships" ? " (tenancy memberships)" : null}
          </dd>
        </div>
      </dl>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={async (event) => {
          event.preventDefault()
          setSwitchError(null)
          try {
            await auth.signIn(email, password)
            setPassword("")
          } catch (err) {
            setSwitchError(err instanceof Error ? err.message : "Session switch failed")
          }
        }}
      >
        <label className="block">
          <span className="mb-1 block text-xs tracking-wide uppercase">Switch session email</span>
          <Input
            className="h-11 w-56 rounded-none md:h-8"
            type="email"
            placeholder="session email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs tracking-wide uppercase">Switch session password</span>
          <Input
            className="h-11 w-48 rounded-none md:h-8"
            type="password"
            placeholder="session password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
        </label>
        <Button type="submit" variant="secondary" className="h-11 rounded-none md:h-8">
          Switch session
        </Button>
        {switchError ? <p className="text-destructive text-sm">{switchError}</p> : null}
      </form>
    </div>
  )
}

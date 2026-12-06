"use client"

import { useState } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useConsoleAuth } from "@/app/console-auth-provider"

export function ConsoleAuthBanner() {
  const auth = useConsoleAuth()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")

  if (auth.loading && !auth.idToken) {
    return (
      <p className="text-xs text-muted-foreground px-4 py-2 border-b">
        Checking Firebase session…
      </p>
    )
  }

  if (auth.idToken) {
    return (
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs">
        <span className="text-muted-foreground">Signed in</span>
        <Link href="/practice">Practice</Link>
        <span className="font-mono">{auth.user?.email ?? auth.user?.uid}</span>
        <span className="text-muted-foreground">Firm</span>
        <span className="font-mono" data-testid="console-firm">
          {auth.firmId || "no firm on this session"}
        </span>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void auth.signOutUser()
          }}
        >
          <Button type="submit" size="sm" variant="outline" disabled={auth.flowBusy}>
            Sign out
          </Button>
        </form>
        {auth.error ? <span className="text-destructive">{auth.error}</span> : null}
      </div>
    )
  }

  return (
    <form
      className="flex flex-wrap items-end gap-2 border-b px-4 py-2 text-xs"
      onSubmit={async (e) => {
        e.preventDefault()
        await auth.signIn(email, password)
      }}
    >
      <span className="text-muted-foreground w-full sm:w-auto">
        Sign in (Firebase ID token required for API calls)
      </span>
      <Input
        className="h-8 w-48"
        placeholder="email"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        autoComplete="username"
      />
      <Input
        className="h-8 w-40"
        placeholder="password"
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="current-password"
      />
      <Button type="submit" size="sm">Sign in</Button>
      {auth.error ? <span className="text-destructive">{auth.error}</span> : null}
    </form>
  )
}

"use client"

import { useEffect, useState, type FormEvent } from "react"
import { signInWithEmailAndPassword, signOut } from "firebase/auth"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useConsoleAuth } from "@/app/console-auth-provider"
import { secondActorAuth } from "@/lib/console/second-actor-auth"
import { registerSecondActorPrompt, type SecondActorCredential } from "@/lib/console/second-actor-prompt"

export function SecondActorDialog() {
  const uid = useConsoleAuth().user?.uid ?? ""
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<{
    resolve: (credential: SecondActorCredential) => void
    reject: (err: Error) => void
  } | null>(null)

  useEffect(() => {
    const auth = secondActorAuth()
    if (auth.currentUser) void signOut(auth).catch(() => undefined)
  }, [uid])

  useEffect(() => {
    registerSecondActorPrompt(async () => {
      const auth = secondActorAuth()
      const existing = auth.currentUser
      if (existing) {
        const idToken = await existing.getIdToken(true)
        return { idToken, uid: existing.uid }
      }
      return new Promise<SecondActorCredential>((resolve, reject) => {
        setError(null)
        setPassword("")
        setOpen(true)
        setPending({ resolve, reject })
      })
    })
    return () => registerSecondActorPrompt(null)
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    try {
      const credential = await signInWithEmailAndPassword(secondActorAuth(), email.trim(), password)
      const idToken = await credential.user.getIdToken(true)
      pending?.resolve({ idToken, uid: credential.user.uid })
      setPending(null)
      setPassword("")
      setOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Second-actor sign-in failed")
    }
  }

  function cancel() {
    pending?.reject(new Error("Second-actor approval was cancelled"))
    setPending(null)
    setOpen(false)
  }

  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="second-actor-title"
        data-testid="second-actor-dialog"
        className="bg-background w-full max-w-md border p-4"
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <h2 id="second-actor-title" className="text-lg font-semibold">
          Second actor approval
        </h2>
        <p className="text-muted-foreground mt-1 text-sm">
          This step needs a different partner. Sign in to approve it. The current session stays signed in.
        </p>
        <label className="mt-3 block text-sm">
          Email
          <Input
            data-testid="second-actor-email"
            className="mt-1"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label className="mt-3 block text-sm">
          Password
          <Input
            data-testid="second-actor-password"
            className="mt-1"
            type="password"
            autoComplete="off"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error ? <p className="text-destructive mt-2 text-sm">{error}</p> : null}
        <div className="mt-4 flex gap-2">
          <Button type="submit" data-testid="second-actor-submit">
            Approve
          </Button>
          <Button type="button" variant="secondary" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  )
}

export type SecondActorCredential = { idToken: string; uid: string }

type Prompt = () => Promise<SecondActorCredential>

let prompt: Prompt | null = null
let pending: Promise<SecondActorCredential> | null = null

export function registerSecondActorPrompt(next: Prompt | null): void {
  prompt = next
}

export function ensureSecondActor(): Promise<SecondActorCredential> {
  if (!prompt) return Promise.reject(new Error("Second-actor sign-in is unavailable"))
  if (!pending) {
    const run = prompt()
    pending = run.finally(() => {
      pending = null
    })
  }
  return pending
}

export type SecondActorCredential = { idToken: string; uid: string }
export type SecondActorPromptRequest = { step: string; target: string }

type Prompt = (request: SecondActorPromptRequest) => Promise<SecondActorCredential>

let prompt: Prompt | null = null

export function registerSecondActorPrompt(next: Prompt | null): void {
  prompt = next
}

/** Every dual-control step asks. A previous sign-in is not reused. */
export function ensureSecondActor(request: SecondActorPromptRequest): Promise<SecondActorCredential> {
  if (!prompt) return Promise.reject(new Error("Second-actor sign-in is unavailable"))
  return prompt(request)
}

/** One token per running step. Releasing one step must not clear another. */
export function createFlowHolds() {
  const tokens = new Set<number>()
  let next = 0
  return {
    get busy() {
      return tokens.size > 0
    },
    acquire() {
      const token = ++next
      tokens.add(token)
      return token
    },
    release(token: number) {
      tokens.delete(token)
    },
  }
}

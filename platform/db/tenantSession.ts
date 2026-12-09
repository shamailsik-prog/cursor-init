/**
 * Tenant scope for Postgres row-level security (postgres/ddl/013_row_level_security.sql).
 * Every tenant query runs inside a transaction that sets app.firm_id and app.user_id
 * with set_config(..., true), so the values die with the transaction.
 * An empty value is what the policies treat as unset: they fail closed.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import pg from "pg"

export type TenantScope = {
  firmId: string
  userId: string
}

const storage = new AsyncLocalStorage<TenantScope>()

const SET_TENANT_SQL =
  "SELECT set_config('app.firm_id', $1, true), set_config('app.user_id', $2, true)"

const LOGIN_BYPASS_SQL = `SELECT r.rolsuper OR r.rolbypassrls AS bypass
  FROM pg_catalog.pg_roles r
 WHERE r.rolname = session_user`

/**
 * Right after BEGIN. session_user is the login, before any SET ROLE.
 * A superuser or BYPASSRLS login can RESET ROLE inside the callback and read every firm.
 */
export async function assertTenantLogin(client: pg.PoolClient): Promise<void> {
  const found = await client.query<{ bypass: boolean }>(LOGIN_BYPASS_SQL)
  if (!found.rows[0] || found.rows[0].bypass) {
    throw new Error("tenant session refuses a superuser or BYPASSRLS login")
  }
}

const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

function requiredId(value: string, label: "firm" | "user"): string {
  const trimmed = value.trim()
  if (trimmed === "" || !TENANT_ID.test(trimmed)) {
    throw new Error(`tenant scope requires a ${label} id`)
  }
  return trimmed
}

export function currentTenant(): TenantScope | undefined {
  return storage.getStore()
}

/** Run fn with the firm and user the row policies will see. */
export async function runWithTenant<T>(scope: TenantScope, fn: () => Promise<T>): Promise<T> {
  const firmId = requiredId(scope.firmId, "firm")
  const userId = requiredId(scope.userId, "user")
  return storage.run({ firmId, userId }, fn)
}

/**
 * Bind the current scope, or empty strings when the caller opened no scope.
 * Empty strings fail closed in the policies. The third argument is is_local.
 */
export async function applyTenantSettings(client: pg.PoolClient): Promise<void> {
  const scope = storage.getStore()
  await client.query(SET_TENANT_SQL, [scope?.firmId ?? "", scope?.userId ?? ""])
}

/**
 * One transaction as app_runtime. Pass p6_service only for a master write.
 * The login is refused when it is a superuser or has BYPASSRLS, before SET ROLE,
 * so the callback cannot RESET ROLE back to a login that bypasses row security.
 * The role name is a fixed choice, never a caller string.
 */
export async function withTenantTransaction<T>(
  pool: pg.Pool,
  scope: TenantScope,
  fn: (client: pg.PoolClient) => Promise<T>,
  role: "app_runtime" | "p6_service" = "app_runtime",
): Promise<T> {
  return runWithTenant(scope, async () => {
    const client = await pool.connect()
    try {
      await client.query("BEGIN")
      await assertTenantLogin(client)
      if (role === "p6_service") await client.query("SET LOCAL ROLE p6_service")
      else await client.query("SET LOCAL ROLE app_runtime")
      await applyTenantSettings(client)
      const result = await fn(client)
      await client.query("COMMIT")
      return result
    } catch (error) {
      try {
        await client.query("ROLLBACK")
      } catch {
        // The original error is the one the caller must see.
      }
      throw error
    } finally {
      client.release()
    }
  })
}

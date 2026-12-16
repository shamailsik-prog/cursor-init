"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { ApiOutcome } from "@/app/practice/api-outcome"
import { getFunction, type LawyerCall } from "@/app/practice/calls"
import { judgeStep } from "@/app/practice/outcome"
import { useLawyerAuth } from "@/app/practice/use-lawyer-auth"

type MatterItem = { matterId?: string; title?: string; status?: string }

export default function PracticeHomePage() {
  const { auth, ready, signedIn } = useLawyerAuth()
  const [call, setCall] = useState<LawyerCall | null>(null)

  useEffect(() => {
    if (!signedIn) return
    let cancelled = false
    void getFunction(auth, "/api/d1/matter/listMatters", { limit: 20 }).then((result) => {
      if (!cancelled) setCall(result)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, auth])

  const listIdentifier =
    call?.body && typeof call.body === "object" && Array.isArray((call.body as { items?: unknown }).items) ? "list" : null
  const listJudged = call ? judgeStep({ status: call.status, body: call.body, identifier: listIdentifier }) : null
  const items = listIdentifier && call?.body && typeof call.body === "object" ? (call.body as { items: MatterItem[] }).items : []

  return (
    <main className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl">Practice</h1>
      <p className="text-sm">
        Intake, conflict check, matter, document, draft, citation gate, approval, filing package, then export.
        Statutes are read from the connected corpus.
      </p>
      {!ready ? <p className="text-sm">Checking Firebase session…</p> : null}
      {ready && !signedIn ? <p className="text-sm">Sign in required.</p> : null}
      {call && listJudged?.kind === "failure" ? (
        <ApiOutcome step="listMatters" status={call.status} body={call.body} identifier={listIdentifier} />
      ) : null}
      {listJudged?.kind === "recorded" ? (
        <ul className="flex flex-col gap-2 text-sm">
          {items.length === 0 ? <li>No matters yet.</li> : null}
          {items.map((item) =>
            item.matterId ? (
              <li key={item.matterId}>
                <Link href={`/practice/matters/${item.matterId}`}>
                  {item.title || item.matterId} · {item.status || "matter"}
                </Link>
              </li>
            ) : null
          )}
        </ul>
      ) : null}
    </main>
  )
}

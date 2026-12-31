"use client"

import { useParams } from "next/navigation"
import { MatterNav } from "@/app/practice/matter-nav"

export default function ArgumentStrategyPage() {
  const params = useParams<{ matterId: string }>()
  const matterId = typeof params.matterId === "string" ? params.matterId : ""
  return (
    <main className="flex flex-col gap-4">
      <MatterNav matterId={matterId} />
      <h1 className="font-heading text-2xl" data-testid="strategy-heading">
        Argument strategy
      </h1>
      <p data-testid="strategy-verification">[REQUIRES VERIFICATION]</p>
    </main>
  )
}

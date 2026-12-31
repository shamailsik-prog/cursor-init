"use client"

import Link from "next/link"

export function MatterNav({ matterId, draftId }: { matterId: string; draftId?: string }) {
  const base = `/practice/matters/${matterId}`
  return (
    <nav className="flex flex-wrap gap-3 border-b pb-3 text-sm" aria-label="Matter steps">
      <Link href={base}>Matter</Link>
      <Link href={`${base}/documents`}>Documents</Link>
      <Link href={`${base}/vault`}>Vault</Link>
      <Link href={`${base}/index`}>Index</Link>
      <Link href={`${base}/trial`}>Trial brief</Link>
      <Link href={`${base}/drafts`}>Drafts</Link>
      <Link href={`${base}/drafts#generate`}>Generate draft</Link>
      <Link href={`${base}/contracts`}>Contract Maker</Link>
      <Link href={`${base}/arguments`}>Arguments</Link>
      <Link href={`${base}/strategy`}>Argument strategy</Link>
      <Link href={`${base}/agreements`}>Corporate agreements</Link>
      <Link href={`${base}/contract-reviews`}>Contract Review</Link>
      <Link href={`${base}/compendium`}>Compendium</Link>
      {draftId ? <Link href={`${base}/drafts/${draftId}/gate`}>Citation gate</Link> : null}
      {draftId ? <Link href={`${base}/drafts/${draftId}/approve`}>Partner approval</Link> : null}
      <Link href={draftId ? `${base}/filing?draftId=${encodeURIComponent(draftId)}` : `${base}/filing`}>
        Filing package
      </Link>
      <Link href={`${base}/export`}>Export matter</Link>
    </nav>
  )
}

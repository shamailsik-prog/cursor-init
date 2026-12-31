import Link from "next/link"
import { ConsoleAuthBanner } from "@/app/console-auth-banner"
import { ConsoleAuthProvider } from "@/app/console-auth-provider"
import { SecondActorDialog } from "@/app/second-actor-dialog"

export default function PracticeLayout({ children }: { children: React.ReactNode }) {
  return (
    <ConsoleAuthProvider>
      <ConsoleAuthBanner />
      <SecondActorDialog />
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
        <nav className="flex flex-wrap gap-3 text-sm" data-testid="practice-nav">
          <Link href="/practice">Practice</Link>
          <Link href="/practice/dashboard">Dashboard</Link>
          <Link href="/practice/intake">Client intake</Link>
          <Link href="/practice/conflicts">Conflict check</Link>
          <Link href="/practice/matters/open">Open matter</Link>
          <Link href="/library">Law library</Link>
          <Link href="/practice/library/citations">Citation viewer</Link>
          <Link href="/practice/statutes">Statutes</Link>
          <Link href="/practice/research">Research</Link>
          <Link href="/practice/knowledge">Knowledge</Link>
          <Link href="/practice/unreported-judgments">Unreported</Link>
          <Link href="/practice/compendium">Compendium</Link>
          <Link href="/practice/internal-discovery">Internal discovery</Link>
          <Link href="/practice/style-profile">Style profile</Link>
          <Link href="/practice/draft-critique">Draft critique</Link>
          <Link href="/practice/court-presence">Court presence</Link>
          <Link href="/practice/associate-roster">Associate roster</Link>
          <Link href="/practice/notifications">Notifications</Link>
          <Link href="/practice/witness-cross-exam">Witness cross-exam</Link>
        </nav>
        {children}
      </div>
    </ConsoleAuthProvider>
  )
}

import Link from "next/link"
import { ConsoleAuthBanner } from "@/app/console-auth-banner"
import { ConsoleAuthProvider } from "@/app/console-auth-provider"
import { SecondActorDialog } from "@/app/second-actor-dialog"

export default function LibraryLayout({ children }: { children: React.ReactNode }) {
  return (
    <ConsoleAuthProvider>
      <ConsoleAuthBanner />
      <SecondActorDialog />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-6">
        <nav className="flex flex-wrap gap-3 text-sm">
          <Link href="/practice">Practice</Link>
          <Link href="/library">Law library</Link>
        </nav>
        {children}
      </div>
    </ConsoleAuthProvider>
  )
}
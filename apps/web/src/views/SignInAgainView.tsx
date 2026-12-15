import { useSignal } from "@preact/signals"
import { SignInAgainDialog } from "@ui/sign-in-again-dialog.tsx"
import { SessionStatus, sessionStatus, signIn } from "../state/session.ts"
import { syncNow } from "../state/sync.ts"

/**
 * Asks for the password over the app once the session has ended, and nowhere else. The page under
 * it is not redrawn, so an open editor keeps its text; after signing in the person saves again.
 * A sign-in syncs at once: the changes that waited for a session go out, and the lists catch up
 * without waiting for the next poll.
 */
export function SignInAgainView() {
  const busy = useSignal(false)
  const error = useSignal<string | null>(null)
  return (
    <SignInAgainDialog
      open={sessionStatus.value === SessionStatus.Expired}
      busy={busy.value}
      error={error.value}
      onSignIn={async (password) => {
        busy.value = true
        error.value = null
        error.value = await signIn(password)
        busy.value = false
        if (error.value === null) void syncNow()
      }}
    />
  )
}

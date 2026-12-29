import type { PushSubscriptionData } from "@spy4x/preact-signals/push-subscription"
import { calendars, calendarsLoaded } from "./calendars.ts"
import { clearCache, type DeviceWorker, dropBrowserPush, pageWorker } from "./device.ts"
import { clearOutbox, getOutbox, loadOutbox } from "./outbox.ts"
import { pendingEntries } from "./pending.ts"
import { push, removePushSubscription, savePushSubscription } from "./push.ts"
import { forgetPages } from "./return-page.ts"
import {
  SessionStatus,
  sessionStatus,
  showSignedOut,
  SIGNED_IN_HINT_KEY,
  signOut,
  UNREACHABLE,
} from "./session.ts"
import { completedLoadsSettled, lastSyncedAt, refresh } from "./sync.ts"
import { serverTasks } from "./task-store.ts"
import { toasts } from "./toasts.ts"

/** Shown when the session ended but the copy of the tasks on this device could not be deleted. */
export const CLEAR_FAILED =
  `You are signed out, but the tasks kept on this device could not be deleted. Clear this site's data in the browser's settings.`

/**
 * How many changes made on this device have not reached the server, read from the queue's store
 * and not from what the screens last saw: right after a page load the two differ. Signing out
 * deletes them, so the caller asks first when there are any.
 */
export async function unsentChanges(): Promise<number> {
  await loadOutbox()
  return pendingEntries.value.length
}

/**
 * Deletes what this device keeps of the owner's tasks: the cached lists and tasks, and every queued
 * write, sent or not. The screens' stores are emptied too. Resolves `false` when the cache or the
 * queue could not be emptied, so the caller can say that a copy is still there.
 */
export async function clearDevice(): Promise<boolean> {
  const [cache, queue] = await Promise.allSettled([clearCache(), clearOutbox()])
  emptyScreens()
  return cache.status === `fulfilled` && queue.status === `fulfilled`
}

/** Empties the stores the screens read the lists and tasks from. */
function emptyScreens(): void {
  calendars.value = []
  calendarsLoaded.value = false
  serverTasks.value = []
  lastSyncedAt.value = null
  forgetPages()
}

/**
 * Follows a sign-out in another tab of this device. That tab removes the sign-in hint (or clears all
 * of `localStorage`), and this tab
 * then shows the sign-in screen at once, waits for its own refresh and send to finish, and deletes
 * the cached lists and tasks, so nothing it was still fetching is written back after the other tab
 * cleared the storage. The queue of unsent changes is left to the other tab: Sign out empties it,
 * and a page load after the session ended keeps it on purpose (`forgetEndedSession`). `target` is
 * where the browser sends the `storage` event: the window. Returns the function that stops
 * listening.
 */
export function watchSignOutElsewhere(
  target: Pick<EventTarget, `addEventListener` | `removeEventListener`> = globalThis,
): () => void {
  const listener = (event: Event) => {
    const { key, newValue } = event as StorageEvent
    // A null key means the other tab cleared all of `localStorage`, the hint included.
    if (key !== null && (key !== SIGNED_IN_HINT_KEY || newValue !== null)) return
    const status = sessionStatus.value
    if (status !== SessionStatus.SignedIn && status !== SessionStatus.Expired) return
    showSignedOut()
    void forgetOnThisTab()
  }
  target.addEventListener(`storage`, listener)
  return () => target.removeEventListener(`storage`, listener)
}

async function forgetOnThisTab(): Promise<void> {
  if (!(await runsSettled())) return
  await clearCache().catch(() => {})
  emptyScreens()
}

/**
 * Waits for the send, the refresh and the loads of completed tasks that started while the session
 * was good and may still write what they fetched. Flush and refresh wait for the run in progress,
 * and a new one gets 401 and writes nothing. Resolves `false` when the owner signed in again
 * meanwhile: what is in the cache then belongs to the new session and must stay.
 */
async function runsSettled(): Promise<boolean> {
  await Promise.allSettled([getOutbox().flush(), refresh(), completedLoadsSettled()])
  return sessionStatus.value === SessionStatus.SignedOut
}

/**
 * Signs out and leaves nothing of the owner's on this device:
 *
 * 1. deletes this device's push subscription on the server, while the session can still ask for it;
 * 2. ends the session on the server;
 * 3. drops the subscription in the browser, closes the reminders it is showing, and deletes the
 *    cached tasks and the queued writes ({@link clearDevice}).
 *
 * Resolves `null`, or the message to show when the server could not be reached or refused to end
 * the session. Nothing on the device is touched then, and the subscription is saved again, because
 * the device is still signed in. Unsent writes are deleted without a question: the caller asks
 * first (Settings does).
 *
 * `worker` defaults to `navigator.serviceWorker`; `null` or a browser without one has no
 * subscription and shows no reminders.
 */
export async function signOutOfDevice(
  worker: DeviceWorker | null | undefined = pageWorker(),
): Promise<string | null> {
  const registration = await worker?.getRegistration().catch(() => undefined)
  const subscription = await registration?.pushManager?.getSubscription().catch(() => null)
  if (subscription) {
    try {
      await removePushSubscription(subscription.endpoint)
    } catch (error) {
      // `fetch` rejects with a TypeError when there is no answer: signing out would fail the same way.
      if (error instanceof TypeError) return UNREACHABLE
      // The server answered and kept it. Dropping it in the browser below makes it a dead address,
      // which the server forgets on its next push.
    }
  }
  const message = await signOut()
  if (message !== null) {
    if (subscription) {
      await savePushSubscription(subscription.toJSON() as PushSubscriptionData).catch(() => {})
    }
    return message
  }
  await dropBrowserPush(registration)
  let cleared = await clearDevice()
  if (await runsSettled()) cleared = await clearDevice() && cleared
  if (!cleared) toasts.error({ title: ``, body: CLEAR_FAILED })
  // Settings reads the store: after the next sign-in it shows notifications as off.
  void push.refresh()
  return null
}

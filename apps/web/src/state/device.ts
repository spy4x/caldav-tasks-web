import type { PushSubscriptionLike } from "@spy4x/preact-signals/push-subscription"
import { getStorage } from "./db.ts"

/** The slice of the page's service worker registration that clearing the device uses. */
export interface DeviceRegistration {
  /** An old browser has none. */
  readonly pushManager?: { getSubscription(): Promise<PushSubscriptionLike | null> }
  /** The notifications this app is showing now. */
  getNotifications?(): Promise<{ close(): void }[]>
}

/** Service-worker port of the device clean-up. `navigator.serviceWorker` satisfies it. */
export interface DeviceWorker {
  getRegistration(): Promise<DeviceRegistration | undefined>
}

/** The page's service worker container; `undefined` in a browser without one, and in tests. */
export const pageWorker = (): DeviceWorker | undefined =>
  (globalThis.navigator as { serviceWorker?: DeviceWorker } | undefined)?.serviceWorker

/** Deletes every cached list and task from storage. The screens' stores are not touched. */
export async function clearCache(): Promise<void> {
  const storage = getStorage()
  // Dropping a list drops its tasks.
  await storage.replaceCalendars([])
  // A task whose list was never stored is not reached that way.
  for (const task of await storage.listTasks()) await storage.deleteTask(task.href)
}

/**
 * Drops the browser's push subscription and closes the reminders it is showing. The server's copy
 * of the subscription becomes a dead address, which it forgets the next time its push fails.
 */
export async function dropBrowserPush(registration: DeviceRegistration | undefined): Promise<void> {
  const subscription = await registration?.pushManager?.getSubscription().catch(() => null)
  await subscription?.unsubscribe().catch(() => false)
  for (const shown of await registration?.getNotifications?.().catch(() => []) ?? []) shown.close()
}

/**
 * For a page load that the server answered with its own "not signed in" (the session ran out, or
 * the password or `SESSION_SECRET` changed): deletes the cached lists and tasks, drops the push
 * subscription and closes the reminders showing. The queue of unsent changes is kept, so nothing
 * typed offline is lost; it is sent after the next sign-in (spy4x/caldav-tasks-web#112, option 2).
 * Every failure is ignored: the sign-in screen must appear either way.
 */
export async function forgetEndedSession(
  worker: DeviceWorker | null | undefined = pageWorker(),
): Promise<void> {
  const registration = await worker?.getRegistration().catch(() => undefined)
  await Promise.allSettled([clearCache(), dropBrowserPush(registration)])
}

<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; <a href="../README.md#developer-guide">Developer Guide</a> &#10097; Zone Wrappers
</small>

# Zone Wrappers

AngularFire wraps the [framework agnostic Firebase JS SDK](https://github.com/firebase/firebase-js-sdk) and [RxFire](https://github.com/firebaseextended/rxfire) to ensure proper functionality in Zone and Zoneless applications alike.

These wrappers ensure Firebase APIs are called outside of the Angular zone. This isolates side-effects such as timers so that they do not destabilize your application. 

Observables, Promise-based APIs, and those with callbacks will purposely destabilize your application until a initial value is returned, this ensures that server-side rendering (SSR) and static site generation (SSG/pre-rendering) wait for data before rendering the page's HTML.

Some calls are exceptions. They are still zone wrapped, but they do not hold the application unstable, because their first callback may never come or a render has no reason to wait for them: `onLog`, `onTokenChanged`, `beforeAuthStateChanged`, `onMessage`, `onRegistered`, `onUnregistered`, `onConfigUpdate`, `logEvent`, `isSupported`, and in the Realtime Database `onChildAdded`, `onChildChanged`, `onChildMoved`, `onChildRemoved`, `off`, `enableLogging`, `stateChanges`, `auditTrail`, and `fromRef` with a child event. To make a server render wait for Realtime Database data, use `onValue`, `object`, `list`, `listVal`, or `fromRef` with `ListenEvent.value`.

Some functions are not wrapped at all, because they only build or compare values and schedule no work. In `@angular/fire/firestore` and `@angular/fire/firestore/lite` these are the query and reference builders such as `where`, `orderBy`, `query`, `collection` and `doc`, field values such as `increment` and `serverTimestamp`, the `*Equal` comparators, and Firestore's own `setLogLevel`. They are the Firebase SDK's own functions, so they never destabilize your application and never print the warnings described under Logging, wherever you call them.

## Consequences of not Zone wrapping

When using a Firebase or RxFire API without importing from AngularFire or if AngularFire APIs are used outside of an injection context you _may_ experience instability.

When an application is unstable change-detection, two-way binding, and rehydration may not work as expected—leading to both subtle and non-subtle bugs in your application. Further, server-side rendering (SSR) and static site generation (SSG/pre-rendering) may timeout or render a blank page.

A call made in response to user input, such as writing a Firestore document from a click handler, is not exempt. The write succeeds, but in an application that still uses zone.js, Firebase's follow-up work then runs inside Angular's zone, so Angular keeps reporting pending work for well over a minute after the write and runs change detection each time that work fires. Run such calls inside an injection context, as the next section shows.

## Keeping calls inside an injection context

A common way to trip the warning is calling an AngularFire API from inside an asynchronous callback, for example reading a Firestore query with `collectionData` inside a `switchMap` on the signed-in user. The surrounding service is created inside an injection context, but the callback runs *later*, after that context is gone, so AngularFire can no longer wrap the call.

Capture an `EnvironmentInjector` while the context is still active (any field initializer or constructor), then re-establish it inside the callback with [`runInInjectionContext`](https://angular.dev/api/core/runInInjectionContext):

```ts
private readonly injector = inject(EnvironmentInjector);

readonly todos$ = this.user$.pipe(
  switchMap((user) =>
    runInInjectionContext(this.injector, () =>
      collectionData(collection(this.firestore, `users/${user.uid}/todos`)),
    ),
  ),
);
```

Inside `runInInjectionContext`, AngularFire can wrap the call again, so the SSR/change-detection guarantees are restored and the warning goes away.

If a call doesn't depend on the async value, prefer hoisting it out of the callback entirely and running it once where the injection context is still active:

```ts
// Built once where the context is live, then reused, so no wrapping is needed:
private readonly items$ = collectionData(collection(this.firestore, "items"));

readonly refreshed$ = this.refresh$.pipe(switchMap(() => this.items$));
```

Reach for `runInInjectionContext` only when the call genuinely must run inside the callback, as the per-user query above does (it needs the signed-in user's `uid`).

### Why the injection context is required

AngularFire cannot create an injection context, only borrow the one you are already in.

When you call a wrapped API, the first thing AngularFire does is ask Angular for three things with `inject()`: its own scheduler service, Angular's `PendingTasks` register, and an `EnvironmentInjector`. `inject()` only works inside an injection context, so outside of one the first of them throws and the rest are never reached. AngularFire catches that, warns while in dev-mode as described under Logging below, and calls the Firebase API directly with nothing added.

That division is worth knowing, because it explains what you are and are not responsible for:

* **You** supply the context at the call site, from a field initializer, a constructor, or an explicit `runInInjectionContext`.
* **AngularFire** re-enters the environment injector inside a callback you hand to the call itself, whether you pass it as a function or as an observer object such as `{ next, error }`, which is why you never wrap an `onSnapshot` handler yourself. That reaches anything provided at the application level, but not providers declared on a component, and it does not extend to subscribers of a returned Observable, which is what the `switchMap` and `runInInjectionContext` example above is for.

What you lose depends on the call. A call that does asynchronous work, such as `onSnapshot`, `getDoc` or `collectionData`, is normally added to Angular's `PendingTasks` register, which is what server-side rendering waits on before it serializes the page. Called outside a context, it never is. A call that returns immediately, such as `getFirestore`, was never registered anyway, so it loses only the zone handling.

## Logging

You may see a log warning, `Calling Firebase APIs outside of an Injection context may destabilize your application leading to subtle change-detection and hydration bugs. Find more at https://github.com/angular/angularfire/blob/main/docs/zones.md` when developing your application.

Instability can be difficult to track down. To help with debugging, AngularFire emits warnings when it is unable to Zone wrap an API while in dev-mode. **Often these messages can be safely ignored** but we'd rather be verbose.

There are three logging levels in AngularFire:

* **Silent**: when the logging level is set to silent only the above banner is displayed when AngularFire APIs are called outside of an injection context, this is the default when using Zoneless change-detection.
* **Warn**: when the logging level is set to warn, only blocking reads, long-lived tasks, and APIs with high risk of destabilizing your application are logged, this is the default when using ZoneJS.
* **Verbose**: when the logging level is set to verbose, every wrapped AngularFire API called outside of an injection context is logged, helping you track down APIs that may be destabilizing your application. The unwrapped functions described above never log.

You can change the log-level like so:

```ts
import { setLogLevel, LogLevel } from "@angular/fire";

setLogLevel(LogLevel.VERBOSE);
```
<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; <a href="../README.md#developer-guide">Developer Guide</a> &#10097; How AngularFire wraps Firebase APIs
</small>

# How AngularFire wraps Firebase APIs

AngularFire wraps the [framework agnostic Firebase JS SDK](https://github.com/firebase/firebase-js-sdk) and [RxFire](https://github.com/firebaseextended/rxfire) to ensure proper functionality in zone.js and zoneless applications alike.

Called inside an injection context, the wrappers do two things:

* In an application that uses zone.js, they call Firebase APIs outside of the Angular zone. This isolates side-effects such as timers so that they do not destabilize your application.
* In every application, they make server-side rendering and pre-rendering wait for the calls that load data.

## Contents

* [Which calls hold your application unstable](#which-calls-hold-your-application-unstable)
  * [Wrapped calls that do not hold the application](#wrapped-calls-that-do-not-hold-the-application)
  * [Functions that are not wrapped](#functions-that-are-not-wrapped)
* [What goes wrong outside an injection context](#what-goes-wrong-outside-an-injection-context)
  * [Firestore writes from an event handler](#firestore-writes-from-an-event-handler)
  * [Batched writes](#batched-writes)
* [Keeping calls inside an injection context](#keeping-calls-inside-an-injection-context)
  * [Hoisting a call out of the callback](#hoisting-a-call-out-of-the-callback)
  * [Hooks, handlers and `async` functions](#hooks-handlers-and-async-functions)
  * [Why the injection context is required](#why-the-injection-context-is-required)
* [Logging](#logging)
  * [What a warning means](#what-a-warning-means)
  * [Logging levels](#logging-levels)
  * [Changing the logging level](#changing-the-logging-level)

## Which calls hold your application unstable

Called inside an injection context, some wrapped APIs purposely destabilize your application for a time. This ensures that server-side rendering (SSR) and static site generation (SSG/pre-rendering) wait for data before rendering the page's HTML.

* An API that returns an Observable holds the application until the first value arrives.
* An API that returns a Promise holds it until the Promise settles.
* An API that takes a callback holds it until the callback first runs.

An API that returns anything else does not hold the application, even when you can `await` what it returns:

* the `UploadTask` from `uploadBytesResumable`
* the reference from the Realtime Database's `push`
* the task from `loadBundle`
* the batch from `writeBatch`
* the function from `httpsCallable`

### Wrapped calls that do not hold the application

Some calls are exceptions. They are still wrapped, but they do not hold the application unstable, because their first callback may never come or a render has no reason to wait for them:

* `onLog`, `onTokenChanged`, `beforeAuthStateChanged`, `onMessage`, `onRegistered`, `onUnregistered`, `onConfigUpdate`, `logEvent` and `isSupported`
* in the Realtime Database: `onChildAdded`, `onChildChanged`, `onChildMoved`, `onChildRemoved`, `off`, `enableLogging`, `stateChanges`, `auditTrail`, and `fromRef` with a child event

To make a server render wait for Realtime Database data, use `get`, `onValue`, `object`, `objectVal`, `list`, `listVal`, or `fromRef` with `ListenEvent.value`.

### Functions that are not wrapped

Some functions are not wrapped at all, because they only build or compare values and schedule no work. In `@angular/fire/firestore` and `@angular/fire/firestore/lite` these are:

* the query and reference builders, such as `where`, `orderBy`, `query`, `collection` and `doc`
* field values, such as `increment` and `serverTimestamp`
* the `*Equal` comparators
* Firestore's own `setLogLevel`

They are the Firebase SDK's own functions, so they never destabilize your application and never print the warnings described under Logging, wherever you call them.

## What goes wrong outside an injection context

When using a Firebase or RxFire API without importing from AngularFire or if AngularFire APIs are used outside of an injection context you _may_ experience instability.

When an application is unstable change-detection, two-way binding, and rehydration may not work as expected—leading to both subtle and non-subtle bugs in your application. Further, server-side rendering (SSR) and static site generation (SSG/pre-rendering) may timeout or render a blank page.

### Firestore writes from an event handler

A Firestore write made in response to user input, such as `setDoc`, `addDoc`, `updateDoc` or `deleteDoc` in a click handler, where no injection context is active, is not exempt.

The write succeeds and the page updates. But in an application that still uses zone.js, Firebase's follow-up work then runs inside Angular's zone, so Angular:

* keeps reporting pending work for well over a minute after the write
* runs change detection each time that work fires

This rarely shows to users, but anything that waits for the application to become stable waits that long too, such as `fixture.whenStable()` in a component test.

Run such writes inside an injection context, as [Keeping calls inside an injection context](#keeping-calls-inside-an-injection-context) shows.

### Batched writes

Among these writes, a batch is the exception. AngularFire returns the batch from `writeBatch` unwrapped, so its `commit()` runs inside Angular's zone even within an injection context.

1. Create the batch inside an injection context.
2. Call `commit()` outside Angular's zone.

```ts
private readonly firestore = inject(Firestore);
private readonly injector = inject(EnvironmentInjector);
private readonly ngZone = inject(NgZone);

async archive(ids: string[]) {
  const batch = runInInjectionContext(this.injector, () => writeBatch(this.firestore));
  for (const id of ids) {
    batch.update(doc(this.firestore, "items", id), { archived: true });
  }
  await this.ngZone.runOutsideAngular(() => batch.commit());
}
```

## Keeping calls inside an injection context

A common way to trip the warning is calling an AngularFire API from inside an asynchronous callback, for example reading a Firestore query with `collectionData` inside a `switchMap` on the signed-in user. The surrounding service is created inside an injection context, but the callback runs *later*, after that context is gone, so AngularFire can no longer wrap the call.

Capture an `EnvironmentInjector` while the context is still active (any field initializer or constructor), then re-establish it inside the callback with [`runInInjectionContext`](https://angular.dev/api/core/runInInjectionContext):

```ts
private readonly firestore = inject(Firestore);
private readonly injector = inject(EnvironmentInjector);
private readonly user$ = user(inject(Auth));

readonly todos$ = this.user$.pipe(
  switchMap((user) =>
    user
      ? runInInjectionContext(this.injector, () =>
          collectionData(collection(this.firestore, `users/${user.uid}/todos`)),
        )
      : of([]),
  ),
);
```

`user` emits `null` while nobody is signed in, so the query runs only once there is a user.

Inside `runInInjectionContext`, AngularFire can wrap the call again, so the SSR/change-detection guarantees are restored and the warning goes away.

### Hoisting a call out of the callback

If a call doesn't depend on the async value, prefer hoisting it out of the callback entirely and running it once where the injection context is still active:

```ts
// Built once where the context is live, then reused, so no wrapping is needed:
private readonly items$ = collectionData(collection(this.firestore, "items"));

readonly refreshed$ = this.refresh$.pipe(switchMap(() => this.items$));
```

Reach for `runInInjectionContext` only when the call genuinely must run inside the callback, as the per-user query above does (it needs the signed-in user's `uid`).

### Hooks, handlers and `async` functions

The same applies to these, none of which run inside an injection context:

* lifecycle hooks such as `ngOnInit`
* `async` functions
* `.then` callbacks
* event handlers such as a click handler

In an `async` function, the context also ends at the first `await`, so one `runInInjectionContext` around the whole function covers only the calls up to and including the first awaited one. Wrap each call instead:

```ts
private readonly firestore = inject(Firestore);
private readonly injector = inject(EnvironmentInjector);

async loadTodos(uid: string) {
  const profile = await runInInjectionContext(this.injector, () =>
    getDoc(doc(this.firestore, `users/${uid}`)),
  );
  const todos = await runInInjectionContext(this.injector, () =>
    getDocs(collection(this.firestore, `users/${uid}/todos`)),
  );
  return { profile: profile.data(), todos: todos.docs.map((todo) => todo.data()) };
}
```

### Why the injection context is required

AngularFire cannot create an injection context, only borrow the one you are already in.

When you call a wrapped API, the first thing AngularFire does is ask Angular for three things with `inject()`:

1. its own scheduler service
2. Angular's `PendingTasks` register
3. an `EnvironmentInjector`

`inject()` only works inside an injection context, so outside of one the first of them throws and the rest are never reached. AngularFire catches that, warns as described under Logging below, and calls the Firebase API directly with nothing added.

That division is worth knowing, because it explains what you are and are not responsible for:

* **You** supply the context at the call site, from a field initializer, a constructor, or an explicit `runInInjectionContext`.
* **AngularFire** re-enters the environment injector inside a callback you hand to the call itself, whether you pass it as a function or as an observer object such as `{ next, error }`, which is why you never wrap an `onSnapshot` handler yourself.
  * That reaches anything provided at the application level, but not providers declared on a component.
  * It does not extend to subscribers of a returned Observable, which is what the `switchMap` and `runInInjectionContext` example above is for.

What you lose depends on the call:

* **A call that does asynchronous work**, such as `onSnapshot`, `getDoc` or `collectionData`, is normally added to Angular's `PendingTasks` register, which is what server-side rendering waits on before it serializes the page. Called outside a context, it never is.
* **A call that returns immediately**, such as `getFirestore`, was never registered anyway, so it loses only the zone handling.

## Logging

When a wrapped API is called outside of an injection context in a development build, AngularFire prints a warning once per page load:

```
Calling Firebase APIs outside of an Injection context may destabilize your application leading to subtle change-detection and hydration bugs. Find more at https://github.com/angular/angularfire/blob/main/docs/zones.md
```

Depending on the logging level, it also prints one line per call that names the API, such as `Firebase API called outside injection context: getDocs`.

### What a warning means

The call itself still runs, but AngularFire does not add it to Angular's `PendingTasks` or keep its work outside Angular's zone.

* In an application that renders on the server, a read made outside of an injection context, for example in `ngOnInit`, can leave the page rendered without its data or the response hanging.
* In the browser, a write can keep the application unstable, as described in [Firestore writes from an event handler](#firestore-writes-from-an-event-handler).

Treat each line as a call to move into an injection context.

### Logging levels

There are three logging levels in AngularFire:

* **Silent**: no line per call. In a development build the one-time warning still prints.
* **Warn**: a line for most wrapped APIs. Some print only at Verbose, among them the Firestore writes `addDoc`, `setDoc`, `updateDoc`, `deleteDoc` and `writeBatch`.
* **Verbose**: a line for every wrapped API called outside of an injection context. The unwrapped functions described above never log.

The default level depends on the build and on zone.js:

* **Warn** in a development build of an application that loads zone.js.
* **Silent** otherwise. That includes every production build and an application without zone.js, such as a new zoneless application.

### Changing the logging level

You can change the logging level with `setLogLevel` from `@angular/fire`.

* The `setLogLevel` in `@angular/fire/firestore` is Firestore's own and does not affect these warnings.
* A level you set applies in production builds too, so set Warn or Verbose only in development:

```ts
import { isDevMode } from "@angular/core";
import { setLogLevel, LogLevel } from "@angular/fire";

if (isDevMode()) {
  setLogLevel(LogLevel.VERBOSE);
}
```
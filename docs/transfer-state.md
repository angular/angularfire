<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; <a href="../README.md#developer-guide">Developer Guide</a> &#10097; TransferState
</small>

# TransferState (SSR data transfer with proper hydration)

When you opt a Firestore read in to `TransferState`, the document your server read travels to the browser inside the page, so a [server-rendered](https://angular.dev/guide/ssr) app [hydrates](https://angular.dev/guide/hydration) with its Firestore data already in place:

- Your component gets the document inside `subscribe()`, without waiting for Firestore.
- The content the server rendered stays on screen, with no placeholder while the browser waits for Firestore. For a signed-in visitor's own data a placeholder can still show for a moment, as [A read for the signed-in visitor](#a-read-for-the-signed-in-visitor) explains.
- The read still gets realtime updates. After it emits the server's copy, it listens to the document, as `docData` always does.

If you're familiar with how Angular's `HttpClient` carries its responses from the server to the browser, this is the same idea for Firestore reads. The document travels in Angular's own `TransferState`.

For now this works with `docData`. See [What is not covered yet](#what-is-not-covered-yet) for the reads it leaves out.

## Contents

- [Setup](#setup)
  - [Add the provider](#add-the-provider)
  - [Opt a read in](#opt-a-read-in)
  - [A read for the signed-in visitor](#a-read-for-the-signed-in-visitor)
- [Automatic mode](#automatic-mode)
- [How it works](#how-it-works)
  - [What the page carries](#what-the-page-carries)
  - [On the server](#on-the-server)
  - [In the browser](#in-the-browser)
  - [When the handover ends](#when-the-handover-ends)
  - [With a persistent cache](#with-a-persistent-cache)
- [When a read does not use `TransferState`](#when-a-read-does-not-use-transferstate)
- [Staleness and `maxAge`](#staleness-and-maxage)
  - [Setting a limit](#setting-a-limit)
- [Caching and signed-in renders](#caching-and-signed-in-renders)
  - [Send a signed-in page as private](#send-a-signed-in-page-as-private)
  - [The TransferState entry can hold more than the HTML shows](#the-transferstate-entry-can-hold-more-than-the-html-shows)
  - [Security rules still apply](#security-rules-still-apply)
- [Development-mode messages](#development-mode-messages)
  - [Notes for a read that passes `transferState: true`](#notes-for-a-read-that-passes-transferstate-true)
  - [Notes on the server](#notes-on-the-server)
  - [Notes in the browser](#notes-in-the-browser)
- [What is not covered yet](#what-is-not-covered-yet)

## Setup

You need a server-rendered Angular app whose server runs on Node, which is what `ng new --ssr` creates.

### Add the provider

Add `provideFirestoreTransferState()` to the providers in `app.config.ts`, next to `provideFirestore`:

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { FirebaseApp, initializeBrowserOrServerApp, provideFirebaseApp } from '@angular/fire/app';
import { getFirestore, provideFirestore, provideFirestoreTransferState } from '@angular/fire/firestore';

const firebaseConfig = { /* ...your Firebase configuration... */ };

export const appConfig: ApplicationConfig = {
  providers: [
    // ...the providers your app already has...
    provideFirebaseApp(() => initializeBrowserOrServerApp(firebaseConfig)),
    provideFirestore(() => getFirestore(inject(FirebaseApp))),
    provideFirestoreTransferState(),
  ],
};
```

Add it once, and only in `app.config.ts`. If you add a second copy to a route's `providers`, that copy starts without the documents the server put in the page, so nothing is transferred to the reads under that route.

The example uses `initializeBrowserOrServerApp` because that is what lets the server read as the signed-in visitor. [Step 4 of the Auth guide](auth.md#4-build-the-app-with-initializebrowserorserverapp) explains it. If your app never renders a page for a signed-in visitor, you can use `initializeApp` instead.

### Opt a read in

Pass `transferState: true` to the read:

```ts
import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Firestore, doc, docData } from '@angular/fire/firestore';

@Component({
  selector: 'app-recipe',
  template: `
    @if (recipe(); as recipe) {
      <h1>{{ recipe['title'] }}</h1>
    }
  `,
})
export class RecipeComponent {
  private firestore = inject(Firestore);

  recipe = toSignal(docData(doc(this.firestore, 'recipes/carnitas'), { transferState: true }));
}
```

The same line runs on the server and in the browser. The other options of `docData` (`idField`, `serverTimestamps`) work the same with `transferState`, and so does a reference with a converter.

The rest of this guide calls a read that opts in like this a TransferState read.

Make the call in an injection context, such as a field initializer, a constructor, or inside [`runInInjectionContext()`](https://angular.dev/api/core/runInInjectionContext). [Keeping calls inside an injection context](wrappers.md#keeping-calls-inside-an-injection-context) has the details.

### A read for the signed-in visitor

User-specific data usually lives in a document whose path includes the user's uid, such as `accounts/<uid>`. Your component does not know the uid when it is created. It gets the uid asynchronously, when the `user` observable from `@angular/fire/auth` emits the signed-in user. A read that needs the uid is therefore typically made inside an RxJS operator such as `switchMap`, and code inside an operator runs later, outside the component's injection context. Wrap the call in `runInInjectionContext` to give it one:

```ts
import { Component, Injector, inject, runInInjectionContext } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Auth, user } from '@angular/fire/auth';
import { Firestore, doc, docData } from '@angular/fire/firestore';
import { of, switchMap } from 'rxjs';

@Component({
  selector: 'app-account',
  template: `
    @if (account(); as account) {
      <p>{{ account['plan'] }}</p>
    }
  `,
})
export class AccountComponent {
  private firestore = inject(Firestore);
  private injector = inject(Injector);

  account = toSignal(user(inject(Auth)).pipe(
    switchMap(visitor => visitor
      ? runInInjectionContext(this.injector, () => docData(doc(this.firestore, 'accounts', visitor.uid), { transferState: true }))
      : of(undefined)),
  ));
}
```

The server needs the visitor's ID token to make this read. The [Auth guide](auth.md#server-side-rendering) walks through the 4 steps that get it there.

Do not leave out `runInInjectionContext`. Without it the document is not transferred, and the server render does not track the read either, so the page can be sent before the Firestore document arrives. See [Keeping calls inside an injection context](wrappers.md#keeping-calls-inside-an-injection-context).

In the browser, this read starts a moment after the page loads. Firebase Auth first has to load the user's saved sign-in state from browser storage and check it with Firebase, and `user` emits only once that has finished. The read then gets the server's copy of the document, without waiting for Firestore. Until then your component has no value, so if your template shows a placeholder while it waits, you will see the placeholder for that moment.

## Automatic mode

If you want every `docData` read to be a TransferState read, you do not have to change each call. Pass `transferState: true` to the provider instead:

```ts
provideFirestoreTransferState({ transferState: true }),
```

You can still opt a single read out:

```ts
docData(doc(this.firestore, 'recipes/carnitas'), { transferState: false });
```

Automatic mode covers every `docData` read the server makes while it renders. That includes a read made by a route guard or a resolver, even when the page never shows its value. Each of those documents is copied into the page whole, so read [Caching and signed-in renders](#caching-and-signed-in-renders) before you turn this on in an app that renders pages for signed-in visitors.

## How it works

This section explains what ends up in your page and when a read gets the server's copy, which helps when a read does not behave the way you expected.

### What the page carries

On the server, AngularFire stores each document in Angular's `TransferState` under the key `@angular/fire/firestore`, and Angular writes it into the `<script id="ng-state">` element of the initial HTML. This is what that key holds for a page that reads one document, `recipes/carnitas`, in the project `demo-app`. The `bundle` string is shortened here:

```json
{
  "version": 1,
  "documents": {
    "demo-app|(default)|recipes/carnitas": {
      "path": "recipes/carnitas",
      "projectId": "demo-app",
      "databaseId": "(default)",
      "createdAt": 1797484117360,
      "packaged": {
        "type": "firestore/documentSnapshot/1.0",
        "bundle": "136{\"metadata\":{...}}154{\"documentMetadata\":{...}}315{\"document\":{\"name\":\"projects/demo-app/databases/(default)/documents/recipes/carnitas\",\"fields\":{\"title\":{\"stringValue\":\"Carnitas\"},\"servings\":{\"integerValue\":\"4\"}},...}}",
        "bundleSource": "DocumentSnapshot",
        "bundleName": "recipes/carnitas"
      }
    }
  }
}
```

Each record under `documents` is a TransferState entry. AngularFire's console messages use that name, and so does the rest of this guide. In a TransferState entry, `packaged` holds the document as a [serialized snapshot](https://firebase.google.com/docs/web/ssr-apps), which is what the Firebase SDK's `DocumentSnapshot.toJSON()` returns. The other fields say which document it is and when the server saved it.

A TransferState entry holds the whole Firestore document, including fields your template does not show, and anyone who can load the page can read it in the page source. [Caching and signed-in renders](#caching-and-signed-in-renders) covers what to do about that.

### On the server

Angular turns the page into HTML once the application is stable, so that is also where a TransferState read stops saving values:

- Until the application first reports stable, the read delivers every value to your code, and each value replaces the Firestore document's TransferState entry. That keeps the HTML and the TransferState entry in sync.
- A value that arrives after that is not delivered and not saved for that render. The read's snapshot listener in the browser delivers it after the page loads.

A document that does not exist gets a TransferState entry too, so the browser's read starts with `undefined` without waiting.

### In the browser

When a TransferState read subscribes and the page has an entry for its document, this is what happens:

1. The read emits the server's copy inside `subscribe()`, before it makes any request to Firestore. A component that reads in a field initializer, or through the `async` pipe, has the value in its first render.
2. The read loads the serialized snapshot into Firestore's local cache with the SDK's `loadBundle`, unless the cache already holds that version of the document.
3. The read attaches the usual snapshot listener to your own reference. The listener starts from the cached copy.
4. The listener's first snapshots repeat the document you were just handed, once from the cache and once when the backend confirms it. The read drops those. It delivers the first snapshot that differs, and everything after it.

If several reads ask for the same document, for example from 2 components, each of them gets the server's copy this way. The serialized snapshot is loaded into the cache only once.

### When the handover ends

TransferState entries are served only while the page is starting up. Once the application first reports stable in the browser, AngularFire discards them, and every later read is an ordinary read. It works as `docData` does without `TransferState` and emits when Firestore's first snapshot arrives.

That means a read that starts later has no entry to use, because it was not part of the `TransferState` handover. For example:

- A read made after the visitor navigates inside your app.
- A read inside a `@defer` block that [hydrates](https://angular.dev/guide/incremental-hydration) after the page has loaded.

An application that never reports stable keeps serving its entries, so a read made much later still starts from the value the server rendered. Angular treats an application that [does not become stable](https://angular.dev/guide/hydration#debugging-application-stability) as a mistake and, in development mode, says so in the console after 10 seconds.

### With a persistent cache

If your app uses `persistentLocalCache`, Firestore keeps a small record of every serialized snapshot it loads. AngularFire does not load a version the cache already holds, so a returning visitor's cache gains a record only when a document has changed since their last visit.

## When a read does not use `TransferState`

A read that doesn't use `TransferState` does not fail. It becomes an ordinary read, which emits when Firestore's first snapshot arrives, and your visitor sees no error. In development mode AngularFire prints a note to the console that says why, and [Development-mode messages](#development-mode-messages) lists every note.

A read does not use `TransferState` in any of these cases:

- **The provider is missing, or the read did not ask.** Without `provideFirestoreTransferState()`, or without `transferState: true` on the read or on the provider, `docData` behaves exactly as it did before. You get a note when a read passes `transferState: true` in an app without the provider.
- **The read was called outside an injection context.** AngularFire cannot reach the provider from there. This is what happens inside an RxJS operator, inside the `stream` function of `rxResource`, and after an `await`. You get a note when such a read passes `transferState: true`. The server render does not track a read like this either. [A read for the signed-in visitor](#a-read-for-the-signed-in-visitor) shows the fix.
- **The server is not running the Node build of the Firebase SDK.** Only that build can serialize a snapshot. Some edge runtimes resolve the browser build instead. They still render the page, but no TransferState entries are sent in the initial HTML.
- **The server's snapshot had pending writes.** This happens when your own server code writes to the document while the page renders. Firestore cannot serialize a snapshot that has [pending writes](https://firebase.google.com/docs/firestore/query-data/listen), meaning a local write the backend has not confirmed yet. Your code still receives the value, but the document has no TransferState entry until the backend confirms the write. If the page is rendered before that, the read in the browser is an ordinary read.
- The TransferState entry is older than a `maxAge` you set.
- The application was already stable when the read started in the browser.
- The TransferState entry could not be rebuilt, for example because the page was rendered by a different AngularFire version that writes a different format.

## Staleness and `maxAge`

A TransferState entry is as old as the HTML it arrived in. A prerendered page carries the data from build time, and a page stored by a CDN carries the data from when it was rendered. Your visitor sees that value first, which is the same value the HTML shows, and the read's snapshot listener replaces it with the current one a moment later.

### Setting a limit

By default the browser uses a TransferState entry however old it is. If you want it to ignore older entries, set `maxAge`:

```ts
provideFirestoreTransferState({ maxAge: 5 * 60 * 1000 }), // five minutes, in milliseconds
```

When an entry is older than `maxAge`, the browser ignores it and the read waits for Firestore. If your template shows a placeholder while it waits, the placeholder then replaces the content the server rendered until the read returns.

The age is the difference between the server's clock when it rendered the page and the visitor's clock, so a visitor whose clock is far ahead ignores entries sooner.

## Caching and signed-in renders

### Send a signed-in page as private

When the server renders for a signed-in visitor, it puts that visitor's document into the page twice, once in the HTML and once in the TransferState entry. Send that response with `Cache-Control: private, no-store`, as [step 3 of the Auth guide](auth.md#3-pass-the-cookie-into-the-render) shows, so that no shared cache hands one visitor's page to another.

### The TransferState entry can hold more than the HTML shows

A TransferState entry holds every field of the document, and in automatic mode the page also carries documents that only a route guard or a resolver read. So a page that looks the same for every visitor can still carry one visitor's document. Treat every response rendered with a visitor's ID token as private to that visitor.

### Security rules still apply

Firestore security rules still decide what the server may read. If your app is built with `initializeBrowserOrServerApp` and the request carries the visitor's ID token, the server reads as that visitor. Otherwise it reads as a signed-out client. Either way, a TransferState entry holds nothing that visitor's own browser could not read from Firestore.

## Development-mode messages

AngularFire prints these notes with `console.warn`, in development mode only. Each one starts with `@angular/fire/firestore transferState:`.

### Notes for a read that passes `transferState: true`

These appear on the server and in the browser.

| Note | Meaning |
|---|---|
| `not transferring <path>: docData was called outside an injection context` | AngularFire could not reach the provider from where you made the read. See [A read for the signed-in visitor](#a-read-for-the-signed-in-visitor). |
| `not transferring <path>: provideFirestoreTransferState() is not among the application's providers` | The read asked for the transfer, but your app has not set it up. See [Setup](#setup). |

### Notes on the server

| Note | Meaning |
|---|---|
| `not transferring <path>: serializing threw: ...` | The SDK refused to serialize the snapshot. The usual cause is pending writes. |
| `not transferring <path>: the server resolved a Firestore build that cannot serialize snapshots, only the Node build can` | Your server is running the browser build of the Firebase SDK. |
| `not transferring <path>: the Firestore instance did not report its project and database ids` | AngularFire could not tell which project and database the document belongs to, so it saved no TransferState entry. |
| `the TransferState entry for <path> holds a bundle of <count> characters` | The serialized snapshot is larger than 100,000 characters. It is still transferred. |

### Notes in the browser

| Note | Meaning |
|---|---|
| `no TransferState entry for <path>, the server did not transfer this read` | The page carries entries, but none for this document. The read is an ordinary read. |
| `the TransferState entry for <path> is older than maxAge, ignoring it` | Your app set a `maxAge` and the entry is older than that. See [Staleness and `maxAge`](#staleness-and-maxage). |
| `ignoring TransferState entries written in format <number>, this build reads format <number>` | The page was rendered by a different AngularFire version. |
| `could not rebuild the TransferState entry for <path>, listening normally: ...` | The SDK rejected the serialized snapshot. |
| `could not load the TransferState entry for <path> into the local cache, listening normally: ...` | The read delivered the value, but its listener starts without the cached copy. |
| `<count> TransferState entries were never consumed: <paths>. ...` | The server wrote TransferState entries that no read in the browser asked for before the application became stable. The usual causes are a read that runs only on the server, or one called outside an injection context in the browser. |

## What is not covered yet

`TransferState` reads are not available for these yet:

- Queries: `collectionData` and the other collection reads.
- One-time reads: `getDoc` and `getDocs`.
- `docSnapshots`, which emits snapshots and not data.
- `@angular/fire/firestore/lite`.
- Realtime Database and Storage.

These reads work as they always have. Their data is just not transferred.

<img align="right" width="30%" src="images/database-illo_1x.png">

<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; <a href="../README.md#developer-guide">Developer Guide</a> &#10097; Realtime Database
</small>

# Realtime Database

Store and sync data with our NoSQL cloud database. Data is synced across all clients in realtime, and remains available when your app goes offline.

The Firebase Realtime Database is a cloud-hosted database. Data is stored as JSON and synchronized in realtime to every connected client. When you build cross-platform apps with our iOS, Android, and JavaScript SDKs, all of your clients share one Realtime Database instance and automatically receive updates with the newest data. [Learn more about the Realtime Database](https://firebase.google.com/docs/database).

## Dependency Injection

As a prerequisite, ensure that `AngularFire` has been added to your project as described in the [Quickstart](./install-and-setup.md).

Provide a Database instance in the application's `app.config.ts`:

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { FirebaseApp, provideFirebaseApp, initializeApp } from '@angular/fire/app';
import { provideDatabase, getDatabase } from '@angular/fire/database';

export const appConfig: ApplicationConfig = {
  providers: [
    provideFirebaseApp(() => initializeApp({ ... })),
    provideDatabase(() => getDatabase(inject(FirebaseApp))),
    ...
  ],
  ...
}
```

Next inject `Database` into your component:

```ts
import { Component, inject } from '@angular/core';
import { Database } from '@angular/fire/database';

@Component({...})
export class DepartmentComponent {
  private database = inject(Database);
  ...
}
```

## Firebase API

AngularFire wraps the Firebase JS SDK to ensure proper functionality in Angular, while providing the same API.

Just change your imports from `import { ... } from 'firebase/database'` to `import { ... } from '@angular/fire/database'` and follow the official documentation.

[Getting Started](https://firebase.google.com/docs/database/web/start) | [API Reference](https://firebase.google.com/docs/reference/js/database)

## Convenience observables

AngularFire provides observables to allow convenient use of the Realtime Database with RXJS.

### `object`

The `object()` function creates an observable that emits object changes.

|                 |                                   |
|-----------------|-----------------------------------|
| **function**    | `object(query)`                   |
| **params**      | query: `DatabaseReference\|Query` |
| **return**      | `Observable<QueryChange>`         |

### `objectVal`

The `objectVal()` function creates an observable that emits the value of the node (an object, a primitive, or `null` if it does not exist), optionally with its key mapped to `keyField`.

|                 |                                                                      |
|-----------------|----------------------------------------------------------------------|
| **function**    | `objectVal(query, options?)`                                         |
| **params**      | query: `DatabaseReference\|Query`, options?: `{ keyField?: string }` |
| **return**      | `Observable<T>`                                                      |

### `list`

The `list()` function creates an observable that emits a sorted array for each child event change. The optional `events` parameter will filter which child events populate the array.

|                 |                                                                           |
|-----------------|---------------------------------------------------------------------------|
| **function**    | `list(query, options?)`                                                   |
| **params**      | query: `DatabaseReference\|Query`, options?: `{ events?: ListenEvent[] }` |
| **return**      | `Observable<QueryChange[]>`                                               |

### `listVal`

The `listVal()` function creates an observable that emits an array of child values, optionally with each item's key mapped to `keyField`.

|                 |                                                                      |
|-----------------|----------------------------------------------------------------------|
| **function**    | `listVal(query, options?)`                                           |
| **params**      | query: `DatabaseReference\|Query`, options?: `{ keyField?: string }` |
| **return**      | `Observable<T[]>`                                                    |

### `stateChanges`

The `stateChanges()` function creates an observable that emits each time a change occurs at the reference or query passed. This is useful for tracking the changes in your list. The optional `events` parameter will filter which child events are emitted.

It emits only on child events, which an empty list never produces, so it does not hold the application unstable and a server render does not wait for it. Use `list()` when the render should wait for a list's initial contents.

|                 |                                                                           |
|-----------------|---------------------------------------------------------------------------|
| **function**    | `stateChanges(query, options?)`                                           |
| **params**      | query: `DatabaseReference\|Query`, options?: `{ events?: ListenEvent[] }` |
| **return**      | `Observable<QueryChange>`                                                 |

### `auditTrail`

The `auditTrail()` function creates an observable that emits the entire state trail. This is useful for debugging or replaying the state of a list in your app. The optional `events` parameter will filter which child events populate the array.

Like `stateChanges()`, it waits for child events, so it does not hold the application unstable and a server render does not wait for it.

|                 |                                                                           |
|-----------------|---------------------------------------------------------------------------|
| **function**    | `auditTrail(query, options?)`                                             |
| **params**      | query: `DatabaseReference\|Query`, options?: `{ events?: ListenEvent[] }` |
| **return**      | `Observable<QueryChange[]>`                                               |

### `fromRef`

The `fromRef()` function creates an observable that emits reference changes.

With `ListenEvent.value` it holds the application unstable until the first value is emitted, so a server render waits for the data. With a child event it does not, because it may never emit.

|                 |                                                       |
|-----------------|-------------------------------------------------------|
| **function**    | `fromRef(ref, event)`                                 |
| **params**      | ref: `DatabaseReference\|Query`, event: `ListenEvent` |
| **return**      | `Observable<QueryChange>`                             |

## Connecting to the emulator suite

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { FirebaseApp, provideFirebaseApp, initializeApp } from '@angular/fire/app';
import { connectDatabaseEmulator, getDatabase, provideDatabase } from '@angular/fire/database';

export const appConfig: ApplicationConfig = {
  providers: [
    provideFirebaseApp(() => initializeApp({ ... })),
    provideDatabase(() => {
      const database = getDatabase(inject(FirebaseApp));
      connectDatabaseEmulator(database, 'localhost', 9000);
      return database;
    }),
  ]
}
```

## Working with multiple instances

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { FirebaseApp, initializeApp, provideFirebaseApp } from '@angular/fire/app';
import { getDatabase, provideDatabase } from '@angular/fire/database';

const DATABASE_SHARD_URLS = [
  'https://FOO.firebaseio.com',
  'https://BAR.firebaseio.com',
  'https://BAZ.firebaseio.com',
];

export const appConfig: ApplicationConfig = {
  providers: [
    provideFirebaseApp(() => initializeApp({ ... })),
    provideDatabase(() => getDatabase(inject(FirebaseApp), DATABASE_SHARD_URLS[0])),
    provideDatabase(() => getDatabase(inject(FirebaseApp), DATABASE_SHARD_URLS[1])),
    provideDatabase(() => getDatabase(inject(FirebaseApp), DATABASE_SHARD_URLS[2])),
  ],
};
```

```ts
import { DatabaseInstances } from '@angular/fire/database';

constructor(databases: DatabaseInstances) {
 // databases => Database[]
}
```

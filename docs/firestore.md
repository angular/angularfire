<img align="right" width="30%" src="images/firestore-illo_1x.png">

<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; <a href="../README.md#developer-guide">Developer Guide</a> &#10097; Cloud Firestore
</small>

# Cloud Firestore

Cloud Firestore is a flexible, scalable NoSQL database for mobile, web, and server development from Firebase and Google Cloud. It keeps your data in sync across client apps through realtime listeners and offers offline support for mobile and web so you can build responsive apps that work regardless of network latency or Internet connectivity. 

[Learn more](https://firebase.google.com/docs/firestore)

Cloud Firestore is the API that gives your application access to your database in the cloud or locally in your [emulator](https://firebase.google.com/docs/emulator-suite).

## Dependency Injection

As a prerequisite, ensure that `AngularFire` has been added to your project as described in the [Quickstart](./install-and-setup.md).
Provide a Firestore instance in the application's `app.config.ts`:

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { FirebaseApp, provideFirebaseApp, initializeApp } from '@angular/fire/app';
import { provideFirestore, getFirestore } from '@angular/fire/firestore';

export const appConfig: ApplicationConfig = {
  providers: [
    provideFirebaseApp(() => initializeApp({ ... })),
    provideFirestore(() => getFirestore(inject(FirebaseApp))),
    ...
  ],
  ...
}
```

Next inject `Firestore` into your component:

```typescript
import { Component, inject } from '@angular/core';
import { Firestore } from '@angular/fire/firestore';

@Component({ ... })
export class UserProfileComponent {
    private firestore = inject(Firestore);
    ...
}
```

## Firebase API

AngularFire wraps the Firebase JS SDK to ensure proper functionality in Angular, while providing the same API.

Update the imports from `import { ... } from 'firebase/firestore'` to `import { ... } from '@angular/fire/firestore'` and follow the official documentation.

[Getting Started](https://firebase.google.com/docs/firestore/quickstart#web-modular-api) | [API Reference](https://firebase.google.com/docs/reference/js/firestore)

### Pipeline operations

Firestore Pipeline operations are available from dedicated entrypoints:

```ts
import { field, execute } from '@angular/fire/firestore/pipelines';
import { field as liteField, execute as liteExecute } from '@angular/fire/firestore/lite/pipelines';
```

Choose the Lite path when using Firestore Lite. Inject `Firestore`, create a pipeline with `firestore.pipeline()`, then pass it to `execute()`:

```ts
import { Component, EnvironmentInjector, inject, runInInjectionContext } from '@angular/core';
import { Firestore } from '@angular/fire/firestore/lite';
import { execute, field, greaterThan } from '@angular/fire/firestore/lite/pipelines';

@Component({ ... })
class BooksComponent {
  private firestore = inject(Firestore);
  private injector = inject(EnvironmentInjector);

  loadBooksChained() {
    return runInInjectionContext(this.injector, () => {
      // Method Chaining
      const pipeline = this.firestore.pipeline()
        .collection('books')
        .where(field('rating').greaterThan(4.5));

      return execute(pipeline);
    });
  }

  loadBooksFunctional() {
    return runInInjectionContext(this.injector, () => {
      // Functional Approach
      const pipeline = this.firestore.pipeline()
        .collection('books')
        .where(greaterThan(field('rating'), 4.5));

      return execute(pipeline);
    });
  }
}
```

Methods like these often run later, for example from a click, outside an injection context, so they build and execute the pipeline inside `runInInjectionContext`. [Keeping calls inside an injection context](wrappers.md#keeping-calls-inside-an-injection-context) explains the pattern.

Pipelines require a Firestore Enterprise edition database. Standard edition is limited to Firestore Core operations. See Firebase's [edition comparison](https://firebase.google.com/docs/firestore/compare-editions-for-native-mode), [getting started with pipelines](https://firebase.google.com/docs/firestore/pipelines/get-started-with-pipelines?hl=en), and [performing joins with sub-pipelines](https://firebase.google.com/docs/firestore/pipelines/perform-joins-with-sub-pipelines).

### Reading data

In Cloud Firestore data is stored in `documents` and `documents` are stored in `collections`. The path to data follows `<collection_name>/<document_id>` and continues if there are subcollections. For example, `"users/ABC12345/posts/XYZ6789"` represents:
* `users` collection
* document id `ABC12345`
* `posts` collection
* document id `XYZ6789`


Let's explore reading data in Angular using the `collection` and `collectionData` functions.

In `user-profile.component.ts`:

```typescript
import { Firestore, FirestoreDataConverter, collection, collectionData } from '@angular/fire/firestore';
import { AsyncPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { Observable } from 'rxjs';

export interface UserProfile {
    username: string;
}

/* A converter translates between stored documents and your own type.
 * fromFirestore runs on every document read, so it is where a missing
 * or wrong field gets its default. */
export const userProfileConverter: FirestoreDataConverter<UserProfile> = {
    toFirestore: profile => profile,
    fromFirestore: (snapshot, options) => {
        const data = snapshot.data(options);
        return {
            username: typeof data['username'] === 'string' ? data['username'] : '',
        };
    },
};

@Component({
    selector: 'app-user-profile',
    imports: [AsyncPipe],
    ...
})
export class UserProfileComponent {
    private firestore: Firestore = inject(Firestore); // inject Cloud Firestore
    users$: Observable<UserProfile[]>;

    constructor() {
        // get a reference to the users collection, typed through the converter
        const userProfileCollection = collection(this.firestore, 'users').withConverter(userProfileConverter);

        // get documents (data) from the collection using collectionData
        this.users$ = collectionData(userProfileCollection); // Observable<UserProfile[]>
    }
}
```

`collectionData` returns an `Observable` that we can use to display the data in the template. In `user-profile.component.html`:

```html
    <section>
        <h1>User Profiles</h1>
        <ul>
            @for (user of users$ | async; track user) {
                <li>{{ user.username }}</li>
            }
        </ul>
    </section>
```

The `async` pipe handles unsubscribing from observables.

#### Typed reads

`collection()` and `doc()` return references typed as `DocumentData`, and `collectionData()` and `docData()` return whatever type the reference carries (`docData()` adds `undefined` for a document that does not exist). Two tempting shortcuts do not give you a typed read:

* `collectionData<UserProfile>(collection(this.firestore, 'users'))` does not compile (`TS2345`), because the reference says `DocumentData` and the type argument says `UserProfile`.
* `collectionData(...) as Observable<UserProfile[]>` compiles, but it only tells the compiler what you hope is stored. Nothing checks the documents.

`withConverter()` is the Firebase SDK's way to type a reference. Attach a `FirestoreDataConverter<T>` and every read through that reference returns `T`, with no type argument and no cast. Because `fromFirestore` runs on every document, it is also where you decide what happens to a document that does not match your type. The example above substitutes a default, so one malformed document does not stop the list from rendering. Throwing inside `fromFirestore` instead would error the `collectionData` observable at the first bad document, and the subscription would end.

The `idField` option, `collectionData(ref, { idField: 'id' })`, copies each document's id onto the returned object. It does not validate any other field. With a converter you can do the same inside `fromFirestore` with `snapshot.id`.

#### Server-rendered apps

In a server-rendered app, a document read with `docData` can be handed from the server to the browser, so the page hydrates with its data in place and does not wait for a second read. See [TransferState](transfer-state.md).

### Writing data

To write to Cloud Firestore use the `addDoc` function. It will create a new document at the path specified by the collection. In `user-profile.component.ts`, we'll update the code to add a new document on a `<button>` click.


```typescript
import { Firestore, collection, addDoc, CollectionReference, DocumentReference } from '@angular/fire/firestore';
import { Component, EnvironmentInjector, inject, runInInjectionContext } from '@angular/core';
// Uses UserProfile and userProfileConverter from the example above

@Component({
    selector: 'app-user-profile',
    ...
})
export class UserProfileComponent {
    private firestore: Firestore = inject(Firestore); // inject Cloud Firestore
    private injector = inject(EnvironmentInjector);
    private usersCollection: CollectionReference<UserProfile> =
        collection(this.firestore, 'users').withConverter(userProfileConverter);
    ...

    addUserProfile(username: string) {
        if (!username) return;

        runInInjectionContext(this.injector, () => addDoc(this.usersCollection, { username }))
            .then((documentReference: DocumentReference<UserProfile>) => {
                // the documentReference provides access to the newly created document
            });
    }
}
```
In the `addUserProfile` method we use a reference to the `this.usersCollection` and provide `UserProfile` data to the `addDoc` function. `addDoc` returns a promise that can be used to respond to the successful addition of the data. Errors can also be caught here.

`addUserProfile` runs later, from a click, outside an injection context, so it calls `addDoc` inside `runInInjectionContext`. Without it, in an application that uses zone.js, Angular keeps reporting pending work for well over a minute after the write and runs extra change detection. [Keeping calls inside an injection context](wrappers.md#keeping-calls-inside-an-injection-context) explains the pattern.

#### Choosing a document id before writing

To know a new document's id before it is written, for example to store it in another document, call `doc()` with a collection reference and no path. Firebase generates a random id on the client, without a network request, and nothing is written until you pass the reference to `setDoc`. This replaces `createId()` from the compatibility API.

```typescript
import { doc, setDoc } from '@angular/fire/firestore';
// ...
    async addUserProfileWithId(username: string): Promise<string> {
        const documentReference = doc(this.usersCollection);
        await runInInjectionContext(this.injector, () => setDoc(documentReference, { username }));
        return documentReference.id;
    }
```

`this.usersCollection` and `this.injector` are the fields from the example above this one.

## Loading Firestore lazily

To keep Firestore out of the initial download, leave `provideFirestore` out of `app.config.ts` and get the instance in a component that only a [`@defer` block](https://angular.dev/guide/templates/defer) uses:

```ts
import { AsyncPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { FirebaseApp } from '@angular/fire/app';
import { collection, collectionData, getFirestore } from '@angular/fire/firestore';

@Component({
  selector: 'app-items',
  imports: [AsyncPipe],
  template: `
    @for (item of items$ | async; track $index) {
      <p>{{ item['name'] }}</p>
    }
  `,
})
export class ItemsComponent {
  private firestore = getFirestore(inject(FirebaseApp));
  items$ = collectionData(collection(this.firestore, 'items'));
}
```

```ts
import { Component } from '@angular/core';
import { ItemsComponent } from './items.component';

@Component({
  selector: 'app-home',
  imports: [ItemsComponent],
  template: `
    @defer {
      <app-items />
    } @placeholder {
      <p>Loading...</p>
    }
  `,
})
export class HomeComponent {}
```

The browser downloads Firestore when the block loads. If code that is part of the initial download, such as `app.config.ts`, also imports from `@angular/fire/firestore`, Firestore goes back into the initial download.

`provideFirestore` also starts Auth and App Check, when your app provides them, before it starts Firestore. Without it, nothing may have started them yet, and the component's reads are then sent as if nobody were signed in and without an App Check token. In `ItemsComponent`, inject the ones your app provides before the `getFirestore` call:

```ts
import { AppCheck } from '@angular/fire/app-check';
import { Auth } from '@angular/fire/auth';
// ...
  private auth = inject(Auth);
  private appCheck = inject(AppCheck);
  private firestore = getFirestore(inject(FirebaseApp));
```

With server-side rendering, the server renders only the placeholder of a plain `@defer` block. To have it render the data too, add a [hydrate trigger](https://angular.dev/guide/incremental-hydration), for example `@defer (hydrate on idle)`. This needs `provideClientHydration()` in `app.config.ts`, and before Angular 22 it needs `provideClientHydration(withIncrementalHydration())`.

## Learn More
More information on API methods and other functions can be found on the [Firebase Official Docs](https://firebase.google.com/docs/reference/js/firestore)

# AngularFire Quickstart

## Before you begin

- **Firebase CLI**
  - Setup uses the Firebase CLI (`firebase-tools`). Install it with `npm install -g firebase-tools`, then run `firebase login`. If `ng add` can't find a copy, it installs the newest version for you.
  - A copy older than 14 stops setup with `firebase-tools version 14.0.0+ is required, please upgrade and run again`, and `ng add` does not upgrade a copy you already have.
  - If `ng add` stops before finishing, run it again. A stopped run leaves only an empty `firebase.json`, which the next run reuses.
- **npm 11.6 or later**, if you use npm. Older versions, including the npm 10 that ships with Node.js 20 and 22, cannot install a new Angular 21 project ([npm/cli#9787](https://github.com/npm/cli/issues/9787), `Cannot read properties of null (reading 'edgesOut')`). Update with `npm install -g npm@11`.
  - If it already failed, delete the project folder it left behind before running the command again.
- **Harmless CLI noise.** The Firebase CLI may print a `punycode` deprecation warning or ask about enabling extra features (for example Gemini) during setup. These come from the CLI, not from AngularFire, and are safe to ignore.

### 1. Create a new project

```bash
# Using yarn create
yarn create @angular@21 <project-name>
cd <project-name>
```
or 

```bash
# Using npm create
npm create @angular@21 <project-name>
cd <project-name>
```

optionally installing the tooling directly:
```bash
# Installing the tooling directly
npm install -g @angular/cli@21
ng new <project-name>
cd <project-name>
```

These commands set up an Angular 21 project, the version AngularFire 21 supports.

### 2. Install AngularFire and Firebase

```bash
ng add @angular/fire
```

This installs AngularFire and configures your project. `ng add` will:

1. Prompt you to select the features to enable and the Firebase project to use, signing you in to Firebase if needed.
2. Ask how you want to deploy your app, and set up `ng deploy` for your answer. Step 6 explains the choices.
3. Add `provideFirebaseApp(...)`, along with a provider for each feature you select, to your app configuration (for example `app.config.ts`), with your Firebase configuration inlined. No environment files are created.

### 3. Inject `Firestore`

Open `/src/app/app.ts` and make the following changes:

```ts
import { Component, inject } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { Firestore } from '@angular/fire/firestore';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
  imports: [AsyncPipe],
})
export class App {
  firestore: Firestore = inject(Firestore);

  constructor() {

  }
}
```

### 4. Bind a Firestore collection to a list

In `/src/app/app.ts`:

```ts
import { Component, inject } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { Observable } from 'rxjs';
import { Firestore, FirestoreDataConverter, collection, collectionData } from '@angular/fire/firestore';

interface Item {
  name: string;
}

// Types the collection and checks every document on its way in
const itemConverter: FirestoreDataConverter<Item> = {
  toFirestore: item => item,
  fromFirestore: (snapshot, options) => {
    const data = snapshot.data(options);
    return { name: typeof data['name'] === 'string' ? data['name'] : '' };
  },
};

@Component({
  selector: 'app-root',
  imports: [AsyncPipe],
  templateUrl: './app.html',
  styleUrl: './app.css'
})
export class App {
  firestore: Firestore = inject(Firestore);
  items$: Observable<Item[]>;

  constructor() {
    const aCollection = collection(this.firestore, 'items').withConverter(itemConverter);
    this.items$ = collectionData(aCollection);
  }
}
```

The converter is what gives the read its type. `collection()` alone returns an untyped reference. The [Firestore guide](firestore.md#typed-reads) explains the pattern.

Open `/src/app/app.html`:

```html
<ul>
  @for (item of items$ | async; track item) {
    <li>{{ item.name }}</li>
  }
</ul>
```

### 5. Run your app locally

```bash
ng serve
```

Your Angular app will compile and serve locally, visit it we should find an empty list.

In another tab [start adding data to an `items` collection in Firestore](https://firebase.google.com/docs/firestore/manage-data/add-data). *As we're not authenticating users yet, be sure to start Firestore in **test mode** or allow reading from the `items` collection in Security Rules (`allow read: if true`).*

Once you've created a `items` collection and are inserting documents, you should find data streaming into your Angular application and being rendered in your browser.

### 6. Deploy your app

In step 2, `ng add` asked how you want to deploy your app. If you chose Firebase App Hosting or Firebase Hosting, deploy with:

```bash
ng deploy
```

- **Firebase App Hosting** runs a Node server, so it fits apps that use server-side rendering (SSR). `ng deploy` uploads your source, and App Hosting builds it in Google Cloud. It needs the Blaze pricing plan and Firebase CLI 15.9.0 or later.
- **Firebase Hosting** serves static files, so it fits client-side rendered and prerendered apps. `ng deploy` builds your app and uploads the build.

If you chose not to set up deployment, run `ng add @angular/fire` again. Press Enter at the features prompt without selecting anything, then pick a deploy option.

The [deploy guide](deploy/getting-started.md) explains what `ng add` writes and what `ng deploy` does with it. For App Hosting, [Deploying SSR to App Hosting](app-hosting.md) also covers a common case where an SSR app silently falls back to client-side rendering after deploying.

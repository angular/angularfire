<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; <a href="../README.md#developer-guide">Developer Guide</a> &#10097; App Check
</small>

<img align="right" width="30%" src="images/reCAPTCHA-logo@1x.png">

# App Check

App Check helps protect your API resources from abuse by preventing unauthorized clients from accessing your backend resources. It works with both Firebase services, Google Cloud services, and your own APIs to keep your resources safe.

[Learn More](https://firebase.google.com/docs/app-check)

## Dependency Injection

As a prerequisite, ensure that `AngularFire` has been added to your project as described in the [Quickstart](./install-and-setup.md).

Provide an App Check instance in the application's `app.config.ts`:

```ts
import { ApplicationConfig } from '@angular/core';
import { provideFirebaseApp, initializeApp, getApp } from '@angular/fire/app';
import { provideAppCheck, initializeAppCheck, ReCaptchaV3Provider } from '@angular/fire/app-check';

export const appConfig: ApplicationConfig = {
  providers: [
    provideFirebaseApp(() => initializeApp({ ... })),
    provideAppCheck(() => initializeAppCheck(getApp(), {
        provider: new ReCaptchaV3Provider(/* configuration */),
    })),
    ...
  ],
  ...
}
```

Once App Check is provided, Authentication, Cloud Firestore, Realtime Database, Cloud Storage and callable Cloud Functions send its token with their requests. No other code is needed, unless you [load Firestore lazily](./firestore.md#loading-firestore-lazily).

To call App Check's own functions, such as `getToken`, inject `AppCheck` into your component:

```ts
import { Component, inject} from '@angular/core';
import { AppCheck } from '@angular/fire/app-check';

@Component({ ... })
export class AppCheckComponent {
  private appCheck = inject(AppCheck);
  ...
}
```

## Using App Check with the compat API

There is no compat App Check module. The compat services use the App Check instance that `provideAppCheck` creates, so an app on the compat API sets App Check up with the modular providers:

- Keep `AngularFireModule.initializeApp(...)`, as the compat guide's [Setup](./compat.md#setup) section describes.
- Add `provideFirebaseApp(() => initializeApp(...))` with the same Firebase configuration object, so that both APIs share one Firebase app.
- Add `provideAppCheck(...)`.

In a standalone application, add them to `app.config.ts`:

```ts
import { ApplicationConfig, importProvidersFrom } from '@angular/core';
import { getApp, initializeApp, provideFirebaseApp } from '@angular/fire/app';
import { initializeAppCheck, provideAppCheck, ReCaptchaV3Provider } from '@angular/fire/app-check';
import { AngularFireModule } from '@angular/fire/compat';
import { AngularFirestoreModule } from '@angular/fire/compat/firestore';

const firebaseConfig = { /* your Firebase configuration */ };

export const appConfig: ApplicationConfig = {
  providers: [
    importProvidersFrom(
      AngularFireModule.initializeApp(firebaseConfig),
      AngularFirestoreModule,
    ),
    provideFirebaseApp(() => initializeApp(firebaseConfig)),
    provideAppCheck(() => initializeAppCheck(getApp(), {
      provider: new ReCaptchaV3Provider(/* configuration */),
    })),
  ],
};
```

In an NgModule application the two `provide` functions go in `providers`, not in `imports`:

```ts
import { NgModule } from '@angular/core';
import { getApp, initializeApp, provideFirebaseApp } from '@angular/fire/app';
import { initializeAppCheck, provideAppCheck, ReCaptchaV3Provider } from '@angular/fire/app-check';
import { AngularFireModule } from '@angular/fire/compat';
import { AngularFirestoreModule } from '@angular/fire/compat/firestore';

const firebaseConfig = { /* your Firebase configuration */ };

@NgModule({
  imports: [
    AngularFireModule.initializeApp(firebaseConfig),
    AngularFirestoreModule,
    ...
  ],
  providers: [
    provideFirebaseApp(() => initializeApp(firebaseConfig)),
    provideAppCheck(() => initializeAppCheck(getApp(), {
      provider: new ReCaptchaV3Provider(/* configuration */),
    })),
  ],
  ...
})
export class AppModule {}
```

`AngularFireAuth`, `AngularFirestore`, `AngularFireDatabase`, `AngularFireStorage` and `AngularFireFunctions` then send the App Check token with their requests.

`provideFirebaseApp` is required. Without it a production build stops at startup with `NG0201`, and a development build starts and sends no App Check token, without an error.

## Local development and the debug token

In a development build, and on `localhost` in any build, `provideAppCheck` turns on Firebase's App Check debug provider. The provider you configured is not used there. The Firebase SDK prints a debug token in the browser console instead, for you to register in the Firebase console as [Firebase's debug provider guide](https://firebase.google.com/docs/app-check/web/debug-provider) describes.

To use your configured provider locally, set the flag to `false` in `main.ts`, before the application starts:

```ts
Object.assign(globalThis, { FIREBASE_APPCHECK_DEBUG_TOKEN: false });
```

## Server-side rendering

App Check's reCAPTCHA providers need a browser, so AngularFire skips App Check during server rendering. While a page renders on the server, AngularFire does not call the function you pass to `provideAppCheck`, and no App Check instance is created there. On the server, `inject(AppCheck)` returns `null`, although its type says `AppCheck`. Code that runs on both the server and the browser should check the platform before using it.

### Firebase requests made during server rendering

With no App Check instance on the server, requests to Firebase made while the server renders a page carry no App Check token unless the browser relays one. If you [enforce App Check](https://firebase.google.com/docs/app-check/enable-enforcement) for a Firebase product, requests without a token are rejected. The fix is to hand the browser's token to the server and build the server app with `initializeBrowserOrServerApp`, which passes it on as `appCheckToken`. [Relaying the App Check token](auth.md#relaying-the-app-check-token) in the Authentication guide walks through it. A relayed token wins over `APP_CHECK_ON_SERVER` for Firestore, which sends the server app's token whatever App Check instance the server holds.

In development mode the server console says so once per process: "AngularFire skips App Check during server rendering, so server renders without a relayed App Check token send none", followed by the two ways to change that.

### Running App Check during server rendering

If your app runs App Check on the server on purpose, with a provider that works outside the browser such as a `CustomProvider` backed by the Firebase Admin SDK, provide `APP_CHECK_ON_SERVER` in the server-only config:

```ts
// app.config.server.ts
import { mergeApplicationConfig, ApplicationConfig } from '@angular/core';
import { provideServerRendering, withRoutes } from '@angular/ssr';
import { APP_CHECK_ON_SERVER } from '@angular/fire/app-check';
import { appConfig } from './app.config';
import { serverRoutes } from './app.routes.server';

const serverConfig: ApplicationConfig = {
  providers: [
    provideServerRendering(withRoutes(serverRoutes)),
    { provide: APP_CHECK_ON_SERVER, useValue: true },
  ]
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
```

The function passed to `provideAppCheck` then runs on the server too, so it has to choose a provider that works there.

### AngularFire 21.0.0-rc.1 and earlier

These releases run App Check during server rendering, so the setup in [Dependency Injection](#dependency-injection) fails with `ReferenceError: document is not defined`. Keep `provideAppCheck` out of the config the server uses by moving it into a config only the browser loads:

```ts
// app.config.browser.ts
import { ApplicationConfig, inject, mergeApplicationConfig } from '@angular/core';
import { FirebaseApp } from '@angular/fire/app';
import { provideAppCheck, initializeAppCheck, ReCaptchaV3Provider } from '@angular/fire/app-check';
import { appConfig } from './app.config';

const browserConfig: ApplicationConfig = {
  providers: [
    provideAppCheck(() => initializeAppCheck(inject(FirebaseApp), {
      provider: new ReCaptchaV3Provider(/* configuration */),
    })),
  ]
};

export const config = mergeApplicationConfig(appConfig, browserConfig);
```

Then bootstrap the browser with that config in `main.ts`:

```ts
import { bootstrapApplication } from '@angular/platform-browser';
import { config } from './app/app.config.browser';
import { App } from './app/app';

bootstrapApplication(App, config)
  .catch((err) => console.error(err));
```

The server then has no `AppCheck` provider at all, so inject it with `inject(AppCheck, { optional: true })`, which returns `null` on the server as later releases do.

## Firebase API

AngularFire wraps the Firebase JS SDK to ensure proper functionality in Angular, while providing the same API.

Update the imports from `import { ... } from 'firebase/app-check'` to `import { ... } from '@angular/fire/app-check'` and follow the official documentation.

[Getting Started](https://firebase.google.com/docs/app-check/web/recaptcha-provider) | [API Reference](https://firebase.google.com/docs/reference/js/app-check)

<img align="right" width="30%" src="images/analytics-illo_1x.png">

<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; <a href="../README.md#developer-guide">Developer Guide</a> &#10097; Analytics
</small>

# Analytics

Google Analytics is an app measurement solution, available at no charge, that provides insight on app usage and user engagement.

[Learn more](https://firebase.google.com/docs/analytics)

## Dependency Injection

As a prerequisite, ensure that `AngularFire` has been added to your project as described in the [Quickstart](./install-and-setup.md).

Provide an Analytics instance in the application's `app.config.ts`:

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { FirebaseApp, provideFirebaseApp, initializeApp } from '@angular/fire/app';
import { provideAnalytics, getAnalytics } from '@angular/fire/analytics';

export const appConfig: ApplicationConfig = {
  providers: [
    provideFirebaseApp(() => initializeApp({ ... })),
    provideAnalytics(() => getAnalytics(inject(FirebaseApp))),
    ...
  ],
  ...
}
```

Next inject `Analytics` into your component:

```typescript
import { Component, inject } from '@angular/core';
import { Analytics } from '@angular/fire/analytics';

@Component({ ... })
export class UserProfileComponent {
    private analytics = inject(Analytics);
    ...
}
```

`Analytics` is `null` during server rendering, although its type says `Analytics`, so check it before use.

## Tracking Screen Views

> As of 2026-12-30, this is only available in `@angular/fire@canary`. It will be in 22.1.0.

AngularFire provides `ScreenTrackingService`, which integrates with the Angular Router and automatically logs `screen_view` events on route activations. Add it to `providers` alongside `provideAnalytics` and `provideRouter`:

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { provideRouter } from '@angular/router';
import { FirebaseApp, provideFirebaseApp, initializeApp } from '@angular/fire/app';
import { provideAnalytics, getAnalytics, ScreenTrackingService } from '@angular/fire/analytics';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(routes),
    provideFirebaseApp(() => initializeApp({ ... })),
    provideAnalytics(() => getAnalytics(inject(FirebaseApp))),
    ScreenTrackingService,
  ],
};
```

`provideAnalytics` initializes `ScreenTrackingService` automatically when it is provided. `ScreenTrackingService` is a no-op during server rendering.

> **Consent note:** Listing `ScreenTrackingService` or `UserTrackingService` creates `Analytics` when the app starts, which loads Google's tag and starts sending data (on 22.0.0 that happened only when the app injected `Analytics` or one of these two services). If your app waits for user consent before collecting analytics data, disable collection inside `provideAnalytics` using `setAnalyticsCollectionEnabled` from `@angular/fire/analytics` (`setConsent` with `'denied'` does not prevent the initial hits) and re-enable it after consent is granted:
>
> ```ts
> provideAnalytics(() => {
>   const analytics = getAnalytics(inject(FirebaseApp));
>   setAnalyticsCollectionEnabled(analytics, false);
>   return analytics;
> }),
> ```

## Tracking User Identifiers

> As of 2026-12-30, this is only available in `@angular/fire@canary`. It will be in 22.1.0.

AngularFire provides `UserTrackingService`, which subscribes to Firebase Authentication state changes and keeps the Analytics user ID in sync via `setUserId`. It requires `provideAuth` to track signed-in users and can be added to `providers` alongside `provideAnalytics`:

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { FirebaseApp, provideFirebaseApp, initializeApp } from '@angular/fire/app';
import { provideAuth, getAuth } from '@angular/fire/auth';
import { provideAnalytics, getAnalytics, UserTrackingService } from '@angular/fire/analytics';

export const appConfig: ApplicationConfig = {
  providers: [
    provideFirebaseApp(() => initializeApp({ ... })),
    provideAuth(() => getAuth(inject(FirebaseApp))),
    provideAnalytics(() => getAnalytics(inject(FirebaseApp))),
    UserTrackingService,
  ],
};
```

`provideAnalytics` initializes `UserTrackingService` automatically when it is provided. When both `ScreenTrackingService` and `UserTrackingService` are provided, `ScreenTrackingService` waits for `UserTrackingService.initialized` before logging `screen_view` events. If `provideAuth` is not provided, `UserTrackingService` resolves `initialized` without blocking `ScreenTrackingService`. `UserTrackingService` is a no-op during server rendering.

Listing `UserTrackingService` also creates `Analytics` when the app starts; see the consent note under [Tracking Screen Views](#tracking-screen-views).

## Firebase API

AngularFire wraps the Firebase JS SDK to ensure proper functionality in Angular, while providing the same API.

Update the imports from `import { ... } from 'firebase/analytics'` to `import { ... } from '@angular/fire/analytics'` and follow the official documentation.

[Getting Started](https://firebase.google.com/docs/analytics/get-started?platform=web) | [API Reference](https://firebase.google.com/docs/reference/js/analytics)

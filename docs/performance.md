<img align="right" width="30%" src="images/performance-illo_1x.png">

<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; <a href="../README.md#developer-guide">Developer Guide</a> &#10097; Performance Monitoring
</small>

# Performance Monitoring

Firebase Performance Monitoring is a service that helps you to gain insight into the performance characteristics of your Apple, Android, and web apps.

[Learn More](https://firebase.google.com/docs/perf-mon)

## Dependency Injection

As a prerequisite, ensure that `AngularFire` has been added to your project as described in the [Quickstart](./install-and-setup.md).

Provide a Performance instance in the application's `app.config.ts`:

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { FirebaseApp, provideFirebaseApp, initializeApp } from '@angular/fire/app';
import { providePerformance, getPerformance } from '@angular/fire/performance';

export const appConfig: ApplicationConfig = {
  providers: [
    provideFirebaseApp(() => initializeApp({ ... })),
    providePerformance(() => getPerformance(inject(FirebaseApp))),
    ...
  ],
  ...
}
```

Next inject `Performance` into your component:

```ts
import { Component, inject } from '@angular/core';
import { Performance } from '@angular/fire/performance';

@Component({ ... })
export class PerformanceComponent {
  private performance = inject(Performance);
  ...
}
```

`Performance` is `null` during server rendering, although its type says `Performance`, so check it before use.

## Firebase API

AngularFire wraps the Firebase JS SDK to ensure proper functionality in Angular, while providing the same API.

Update the imports from `import { ... } from 'firebase/performance'` to `import { ... } from '@angular/fire/performance'` and follow the official documentation.

[Getting Started](https://firebase.google.com/docs/perf-mon/get-started-web) | [API Reference](https://firebase.google.com/docs/reference/js/performance)

## RxJS operators

`@angular/fire/performance` also exports RxJS operators (from `rxfire/performance`, wrapped for Angular) that create User Timing API traces picked up by Firebase Performance Monitoring (once `Performance` has been injected) and browser DevTools:

```ts
import { Component, inject } from '@angular/core';
import { Firestore, collection, collectionData } from '@angular/fire/firestore';
import { Performance, traceUntilFirst } from '@angular/fire/performance';

@Component({ ... })
export class ItemsComponent {
  private firestore = inject(Firestore);
  private performance = inject(Performance);
  items$ = collectionData(collection(this.firestore, 'items')).pipe(
    traceUntilFirst('items'),
  );
}
```

| Operator | Behavior |
| --- | --- |
| `traceUntilFirst(name: string)` | Traces from subscription until the first emission. |
| `traceUntilComplete(name: string)` | Traces from subscription until the observable completes. |
| `traceUntil(name: string, test: (value: T) => boolean, options?: { orComplete?: boolean })` | Traces from subscription until the first emission where `test(value)` returns `true` (or until completion if `options.orComplete` is `true`). |
| `traceWhile(name: string, test: (value: T) => boolean, options?: { orComplete?: boolean })` | Starts tracing when `test(value)` returns `true` and stops when an emission returns `false` (or on completion if `options.orComplete` is `true`). |

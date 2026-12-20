<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; <a href="../README.md#developer-guide">Developer Guide</a> &#10097; <a href="./auth.md">Authentication</a> &#10097; Route Guards
</small>

# Authentication Route Guards

`@angular/fire/auth-guard` provides a prebuilt `AuthGuard` (`CanActivate`) and RxJS pipe helpers built on `@angular/fire/auth` to protect Angular routes based on the current user's authentication state, email verification, or custom claims.

Route guards only control navigation in the client app—they do not protect the underlying data. Enforce access with Firebase Security Rules or on your own server.

## Setup

`AuthGuard` is decorated with `@Injectable({ providedIn: 'any' })`, so standalone applications only need `provideFirebaseApp`, `provideAuth`, and `provideRouter` in `app.config.ts`—no extra module import is required:

```ts
import { ApplicationConfig, inject } from '@angular/core';
import { provideRouter } from '@angular/router';
import { FirebaseApp, initializeApp, provideFirebaseApp } from '@angular/fire/app';
import { getAuth, provideAuth } from '@angular/fire/auth';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(routes),
    provideFirebaseApp(() => initializeApp({ /* ...your Firebase config... */ })),
    provideAuth(() => getAuth(inject(FirebaseApp))),
  ],
};
```

For NgModule-based applications, `@angular/fire/auth-guard` also exports `AuthGuardModule`, which provides `AuthGuard`.

## Basic usage

Attach `AuthGuard` to any route's `canActivate` array. By default it applies the `loggedIn` pipe, allowing navigation only when a user is signed in:

```ts
import { Routes } from '@angular/router';
import { AuthGuard } from '@angular/fire/auth-guard';
import { HomeComponent } from './home.component';
import { ItemsComponent } from './items.component';

export const routes: Routes = [
  { path: '', component: HomeComponent },
  { path: 'items', component: ItemsComponent, canActivate: [AuthGuard] },
];
```

> **Note:** Because the default `loggedIn` pipe returns `false` instead of redirecting, a server-rendered route (`RenderMode.Server`) using this setup responds with a 404 page for signed-out visitors. See [Server-side rendering](#server-side-rendering) for how to configure guarded routes in SSR apps.

## Built-in pipes and operators

`@angular/fire/auth-guard` exports the following pipes and RxJS operators:

| Export | Type | Functionality |
|---|---|---|
| `loggedIn` | `AuthPipe` | Default pipe; allows navigation only when a user is signed in (`!!user`). |
| `isNotAnonymous` | `AuthPipe` | Allows navigation only when a user is signed in and not anonymous (`!!user && !user.isAnonymous`). |
| `emailVerified` | `AuthPipe` | Allows navigation only when a user is signed in and `user.emailVerified` is `true`. |
| `idTokenResult` | RxJS operator | Maps `User \| null` to `Observable<IdTokenResult \| null>` via `user.getIdTokenResult()` (or `of(null)` when signed out). |
| `customClaims` | RxJS operator | Pipes `idTokenResult` and emits `idTokenResult.claims` (or `[]` when signed out). |
| `hasCustomClaim(claim)` | `(claim: string) => AuthPipe` | Allows navigation when the claims object has own property `claim`. |
| `redirectUnauthorizedTo(redirect)` | `(redirect: string \| any[]) => AuthPipe` | Allows signed-in users and redirects signed-out users to `redirect`. |
| `redirectLoggedInTo(redirect)` | `(redirect: string \| any[]) => AuthPipe` | Redirects signed-in users to `redirect` and allows signed-out users. |

> **Note:** `hasCustomClaim(claim)` checks whether the claims object has an own property named `claim` (`claims.hasOwnProperty(claim)`), not whether that claim's value is truthy or matches a specific role. To check a claim's value, compose your own pipe with `customClaims` as shown below.

## Customizing `AuthGuard` and the `canActivate` helper

To customize what `AuthGuard` checks or where it redirects, pass an `AuthPipeGenerator` (`(next: ActivatedRouteSnapshot, state: RouterStateSnapshot) => AuthPipe`) through the route's `data.authGuardPipe` property. `data.authGuardPipe` must be a function that returns an RxJS pipe—passing the pipe itself fails at runtime with `TypeError: Unable to lift unknown Observable type`.

```ts
import { ActivatedRouteSnapshot, Routes } from '@angular/router';
import {
  AuthGuard,
  AuthPipeGenerator,
  hasCustomClaim,
  redirectLoggedInTo,
  redirectUnauthorizedTo,
} from '@angular/fire/auth-guard';
import { AdminComponent } from './admin.component';
import { HomeComponent } from './home.component';
import { ItemsComponent } from './items.component';
import { LoginComponent } from './login.component';

const adminOnly: AuthPipeGenerator = () => hasCustomClaim('admin');
const redirectUnauthorizedToLogin: AuthPipeGenerator = () => redirectUnauthorizedTo(['login']);
const redirectLoggedInToItems: AuthPipeGenerator = () => redirectLoggedInTo(['items']);
const belongsToAccount: AuthPipeGenerator = (next: ActivatedRouteSnapshot) =>
  hasCustomClaim(`account-${next.params['id']}`);

export const routes: Routes = [
  { path: '', component: HomeComponent },
  {
    path: 'login',
    component: LoginComponent,
    canActivate: [AuthGuard],
    data: { authGuardPipe: redirectLoggedInToItems },
  },
  {
    path: 'items',
    component: ItemsComponent,
    canActivate: [AuthGuard],
    data: { authGuardPipe: redirectUnauthorizedToLogin },
  },
  {
    path: 'admin',
    component: AdminComponent,
    canActivate: [AuthGuard],
    data: { authGuardPipe: adminOnly },
  },
  {
    path: 'accounts/:id',
    component: AdminComponent,
    canActivate: [AuthGuard],
    data: { authGuardPipe: belongsToAccount },
  },
];
```

You can also use the exported `canActivate` helper with spread syntax to avoid repeating `canActivate` and `data`:

```ts
import { Routes } from '@angular/router';
import { canActivate } from '@angular/fire/auth-guard';

export const routes: Routes = [
  { path: '', component: HomeComponent },
  { path: 'login', component: LoginComponent, ...canActivate(redirectLoggedInToItems) },
  { path: 'items', component: ItemsComponent, ...canActivate(redirectUnauthorizedToLogin) },
  { path: 'admin', component: AdminComponent, ...canActivate(adminOnly) },
  { path: 'accounts/:id', component: AdminComponent, ...canActivate(belongsToAccount) },
];
```

> **Warning:** Do not add a route's own `data` property alongside `...canActivate(...)`. TypeScript allows it, but the second `data` object overwrites the one returned by the helper—silently dropping `authGuardPipe` so `AuthGuard` falls back to `loggedIn` and lets any signed-in user through. When a route needs its own `data`, use `canActivate: [AuthGuard]` with `data: { authGuardPipe: adminOnly, title: 'Admin' }`.

An `AuthPipe` transforms `Observable<User | null>` into `Observable<boolean | string | any[]>`. `AuthGuard` takes the first emission (`take(1)`) and forwards the result to Angular's router:

- `boolean` allows or cancels navigation.
- `any[]` creates a redirect `UrlTree` with `router.createUrlTree(can)`.
- `string` parses a redirect `UrlTree` with `router.parseUrl(can)`.

## Composing custom pipes and using router state

You can compose custom `AuthPipeGenerator` functions with standard RxJS operators.

In a project with TypeScript's `strict` option enabled, pass a pipe built with `customClaims` through `data: { authGuardPipe: ... }` rather than the `canActivate` helper (and without an `: AuthPipeGenerator` annotation). The published `.d.ts` types `customClaims` on `Observable<User>` while `AuthPipe` expects `Observable<User | null>`, so `canActivate(...)` rejects its type under `strict: true`.

```ts
import { AuthPipeGenerator, customClaims } from '@angular/fire/auth-guard';
import { pipe } from 'rxjs';
import { map } from 'rxjs/operators';

// Redirect signed-in users to their profile edit page, or signed-out users to login
// { path: 'profile', ...canActivate(redirectToProfileEditOrLogin) }
const redirectToProfileEditOrLogin: AuthPipeGenerator = () =>
  map((currentUser) => (currentUser ? ['profiles', currentUser.uid, 'edit'] : ['login']));

// Allow navigation only when the user's `role` custom claim equals `'editor'`
// { path: 'articles/:id/edit', component: ArticleEditComponent, canActivate: [AuthGuard], data: { authGuardPipe: editorOnly } }
// `customClaims` emits an empty array when nobody is signed in.
const editorOnly = () =>
  pipe(
    customClaims,
    map((claims) => !Array.isArray(claims) && claims['role'] === 'editor')
  );
```

Because `AuthGuard` invokes `AuthPipeGenerator` with `(next: ActivatedRouteSnapshot, state: RouterStateSnapshot)`, your pipes can also inspect route parameters or the target URL (`state.url`):

```ts
import { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import { AuthPipeGenerator, customClaims } from '@angular/fire/auth-guard';
import { pipe } from 'rxjs';
import { map } from 'rxjs/operators';

// Allow navigation only if :userId matches the authenticated user's uid
// { path: 'user/:userId/edit', component: ProfileEditComponent, ...canActivate(onlyAllowSelf) }
const onlyAllowSelf: AuthPipeGenerator = (next: ActivatedRouteSnapshot) =>
  map((currentUser) => !!currentUser && next.params['userId'] === currentUser.uid);

// Allow navigation only if the user has an admin role claim for :accountId
// { path: 'accounts/:accountId/billing', component: BillingDetailsComponent, canActivate: [AuthGuard], data: { authGuardPipe: accountAdmin } }
const accountAdmin = (next: ActivatedRouteSnapshot, _state: RouterStateSnapshot) =>
  pipe(
    customClaims,
    map((claims) => !Array.isArray(claims) && claims[`account-${next.params['accountId']}-role`] === 'admin')
  );
```

## Writing a functional guard (`CanActivateFn` / `CanMatchFn`)

Angular recommends functional route guards (`CanActivateFn`, `CanMatchFn`) and marks guard classes in a route's `canActivate` array as deprecated. `AuthGuard` continues to work, or you can write a functional guard directly with `inject(Auth)` and `user(auth)` from `@angular/fire/auth`:

```ts
import { inject } from '@angular/core';
import { Auth, user } from '@angular/fire/auth';
import { CanActivateFn, Router } from '@angular/router';
import { map, take } from 'rxjs/operators';

export const authGuard: CanActivateFn = () => {
  const auth = inject(Auth);
  const router = inject(Router);

  return user(auth).pipe(
    take(1),
    map((currentUser) => (currentUser ? true : router.createUrlTree(['/login'])))
  );
};
```

The same pattern works with `CanMatchFn` on `canMatch` routes when you want to skip matching or lazy-loading a route until the user is authorized.

## Server-side rendering

`AuthGuard` reads `user(this.auth)` from the injected `Auth` instance. How a guarded route behaves depends on its Angular render mode:

- **Server rendering (`RenderMode.Server`):** Use `RenderMode.Server` together with the [Server-side Rendering](./auth.md#server-side-rendering) ID-token cookie setup and a guard that redirects, such as `redirectUnauthorizedTo(['login'])`. Signed-in users with a valid token cookie receive the rendered page; signed-out visitors—as well as returning signed-in users whose cookie is missing or holds an expired token—are redirected to `/login`. Avoid a guard that returns `false` (such as the default `loggedIn` pipe in [Basic usage](#basic-usage)), because on `RenderMode.Server` those visitors receive a bare 404 page (`Cannot GET ...`).
- **Client rendering (`RenderMode.Client`):** Works for guarded pages that do not need server rendering, and does not depend on the ID-token cookie.
- **Prerendering (`RenderMode.Prerender`):** Do not use prerendering for routes whose guard requires a signed-in user. The guard runs once at build time with no user, so either the build fails or the redirect is saved as the static page for every visitor.

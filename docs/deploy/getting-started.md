# Deploy your application with `ng deploy`

`ng add @angular/fire` sets up the Angular CLI's `ng deploy` command for your app. It can deploy to Firebase App Hosting or to Firebase Hosting.

## Contents

- [Choose where to deploy](#choose-where-to-deploy)
- [Set up deployment](#set-up-deployment)
  - [Firebase App Hosting](#firebase-app-hosting)
  - [Firebase Hosting](#firebase-hosting)
- [Deploy](#deploy)
  - [Preview a Hosting deploy](#preview-a-hosting-deploy)
- [Which Firebase project `ng deploy` uses](#which-firebase-project-ng-deploy-uses)
- [Older setups: Cloud Functions and Cloud Run](#older-setups-cloud-functions-and-cloud-run)
  - [Configuring Cloud Functions](#configuring-cloud-functions)

## Choose where to deploy

- **Firebase App Hosting** builds your app in Google Cloud and runs its Node server. Use it for an app that uses server-side rendering (SSR).
- **Firebase Hosting** serves static files. Use it for a client-side rendered app, or for one that is fully prerendered. Hosting cannot run a server. If your app uses SSR, every route that is not prerendered loads as a client-rendered page.

App Hosting needs:

- The Blaze pricing plan on the Firebase project.
- App Hosting's Terms of Service accepted in the Firebase console.
- An account with the Owner or IAM Admin role on the project, for the first deploy to a region.
- Firebase CLI (`firebase-tools`) 15.9.0 or later. Hosting works with 14.0.0 or later.

## Set up deployment

```shell
ng add @angular/fire
```

After the features prompt, `ng add` asks "How do you want to deploy this app?" and offers:

- Firebase App Hosting (server-side rendering)
- Firebase Hosting (static and client-rendered apps)
- Don't set up deployment

The prompt starts on App Hosting when your app uses SSR, and on Hosting otherwise. To answer it on the command line, pass `--deploy=apphosting`, `--deploy=hosting` or `--deploy=none`.

To set up deployment in an app that already uses AngularFire, run `ng add @angular/fire` again and press Enter at the features prompt without selecting anything. The deploy prompt starts on what the app already deploys with.

In a workspace with several applications, specify the one to set up:

```shell
ng add @angular/fire --project=[PROJECT_NAME]
```

### Firebase App Hosting

`ng add` prints what App Hosting needs. Then it asks which backend to deploy to, or creates one from an id and a region. A backend is what App Hosting deploys an app to.

It writes two things.

A `deploy` target for your project in `angular.json`:

```json
"deploy": {
  "builder": "@angular/fire:deploy",
  "options": {
    "version": 2,
    "appHostingBackend": "my-backend"
  }
}
```

An `apphosting` entry in `firebase.json`:

```json
{
  "apphosting": {
    "backendId": "my-backend",
    "rootDir": ".",
    "ignore": ["node_modules", ".git", "/dist", ".angular", "firebase-debug.log"]
  }
}
```

Two things to know:

- If you pick a backend that is connected to a GitHub repository, `ng add` asks you to confirm. `ng deploy` uploads your local files, and that replaces what GitHub last rolled out.
- App Hosting builds your app by running `npm run build`. In a workspace with more than one application, make sure the `build` script in `package.json` builds the application you are deploying.

### Firebase Hosting

`ng add` asks which Hosting site to deploy to, or creates one. Then it writes three things.

A `deploy` target for your project in `angular.json`:

```json
"deploy": {
  "builder": "@angular/fire:deploy",
  "options": {
    "version": 2
  }
}
```

A `hosting` entry in `firebase.json`, with your Angular project's name as its `target`:

```json
{
  "hosting": [
    {
      "target": "my-app",
      "public": "dist/my-app/browser",
      "ignore": ["firebase.json", "**/.*", "**/node_modules/**"],
      "rewrites": [{ "source": "**", "destination": "/index.html" }]
    }
  ]
}
```

- `public` is the folder your build writes its browser files to.
- The rewrite serves your app's index page for every URL that matches no file, so the Angular router can handle that URL in the browser.
- The index page is `index.html`. When the build prerenders or renders on a server, it is `index.csr.html`.

The site that the target `my-app` stands for, in `.firebaserc`:

```json
{
  "projects": { "default": "my-firebase-project" },
  "targets": {
    "my-firebase-project": {
      "hosting": { "my-app": ["my-site-id"] }
    }
  }
}
```

If `firebase.json` already has a `hosting` entry for the app, `ng add` keeps the settings you added to it, such as headers and redirects.

`ng add` prints a warning in two cases:

- Your app uses SSR. Hosting cannot run its server.
- Your build has the `localize` option. Such a build writes one folder per locale and no index page above them, so the `hosting` entry has to be changed by hand to serve the locale folders.

## Deploy

```shell
ng deploy
```

In a workspace with several applications, specify the one to deploy:

```shell
ng deploy [PROJECT_NAME]
```

With Firebase App Hosting, `ng deploy` uploads your workspace to the backend. App Hosting builds it in Google Cloud, and the backend's address is printed when the rollout finishes. Nothing is built on your machine.

With Firebase Hosting, `ng deploy`:

1. Builds your app with its `production` configuration.
2. Uploads the build to your Hosting site.

If the build fails, nothing is deployed. To build with another configuration, set `buildTarget` in the deploy options, for example `"buildTarget": "my-app:build:staging"`.

### Preview a Hosting deploy

```shell
ng deploy --preview
```

This builds your app and serves it locally. Press Ctrl+C to stop the preview, then answer whether to deploy.

`--preview` is not available with App Hosting, which has no local build to preview.

## Which Firebase project `ng deploy` uses

- With App Hosting, the default project in `.firebaserc` (`projects.default`) is always used. A `firebaseProject` or `--firebase-project` that names another project stops `ng deploy` with an error.
- With Hosting, the project that has your app's Hosting target in `.firebaserc` is used.

With Hosting, `.firebaserc` can list the target under more than one Firebase project, for example a staging project and a production project. `ng deploy` then deploys only to a project it is told about:

- Set `firebaseProject` in the deploy options, or pass `--firebase-project=[PROJECT_ID]`.
- Without it, `ng deploy` asks which project to use when it runs in a terminal.
- With no terminal, as in an automated job, it stops with an error that lists the projects.

Use a project ID in `firebaseProject`. A project alias is not accepted.

For example, with this in `.firebaserc`:

```json
{
  "projects": { "default": "my-app-staging" },
  "targets": {
    "my-app-staging": {
      "hosting": { "my-app": ["my-app-staging"] }
    },
    "my-app-production": {
      "hosting": { "my-app": ["my-app-production"] }
    }
  }
}
```

and this in `angular.json`:

```json
"deploy": {
  "builder": "@angular/fire:deploy",
  "options": {
    "version": 2,
    "buildTarget": "my-app:build:staging",
    "firebaseProject": "my-app-staging"
  },
  "configurations": {
    "production": {
      "buildTarget": "my-app:build:production",
      "firebaseProject": "my-app-production"
    }
  }
}
```

- `ng deploy` builds the `staging` configuration and deploys it to `my-app-staging`.
- `ng deploy --configuration=production` builds the `production` configuration and deploys it to `my-app-production`.

`buildTarget` is optional. Here it gives each Firebase project its own build configuration, which needs a `staging` configuration in your app's `build` target.

## Older setups: Cloud Functions and Cloud Run

A `deploy` target without `"version": 2` and with `ssr` set deploys your app's server to Cloud Functions or to Cloud Run.

- Deploying server-side rendering to Cloud Functions with `ng deploy` (`ssr: true` or `ssr: 'cloud-functions'`, and the `functionsRuntimeOptions` and `CF3v2` options only it reads) is deprecated in AngularFire 22 and will be removed in AngularFire 23. `ng deploy` prints a warning before the build when it runs in that mode.
- Cloud Run deploys (`ssr: 'cloud-run'`) are not deprecated.

To move such an app to App Hosting, run `ng add @angular/fire` again and choose Firebase App Hosting. That replaces the earlier setup.

### Configuring Cloud Functions

Setting `functionsNodeVersion` and `functionsRuntimeOptions` in your `angular.json` allow you to customize the version of Node.js Cloud Functions is running and run-time settings like timeout, VPC connectors, and memory.

```json
"deploy": {
    "builder": "@angular/fire:deploy",
    "options": {
        "functionsNodeVersion": 22,
        "functionsRuntimeOptions": {
          "memory": "2GB",
          "timeoutSeconds": 10,
          "vpcConnector": "my-vpc-connector",
          "vpcConnectorEgressSettings": "PRIVATE_RANGES_ONLY"
        }
    }
}
```

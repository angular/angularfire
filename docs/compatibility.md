<small>
<a href="https://github.com/angular/angularfire">AngularFire</a> &#10097; Version Compatibility
</small>

# Version Compatibility

Starting with v16, AngularFire major versions align with Angular major versions. The table below lists the dependency and peer dependency ranges declared by each `@angular/fire` release.

| AngularFire | Angular | `firebase` | `rxfire` | `rxjs` | `firebase-tools` (CLI) | TypeScript |
|---|---|---|---|---|---|---|
| `22.x` | `^22.0.0` | `^12.18.0 \|\| ^13.0.0` (peer) | `^6.3.0` | `~7.8.0` | `^14.0.0 \|\| ^15.0.0` | `>=6.0 <6.1` |
| `21.x` | `^21.2.0` | `^12.18.0` (dep) | `^6.2.0` | `~7.8.0` | `^14.0.0 \|\| ^15.0.0` | `>=5.8 <6.0` |
| `20.x` | `^20.0.0` | `^11.8.0` (dep) | `^6.1.0` | `~7.8.0` | `^14.0.0` (`20.0.0`–`20.0.1`), `^14.0.0 \|\| ^15.0.0` (`20.0.3`+) | — |
| `19.x` | `^19.0.0` | `^11.2.0` (`19.0`–`19.1`), `^11.8.0` (`19.2`) (dep) | `^6.1.0` | `~7.8.0` | `^13.0.0` | — |
| `18.x` | `^18.0.0` | `^10.12.0` (dep) | `^6.0.5` | `~7.8.0` | `^13.0.0` | — |
| `17.x` | `^17.0.0` | `^10.7.0` (`17.0`), `^10.12.0` (`17.1`) (dep) | `^6.0.5` | `~7.8.0` | `^12.0.0` (`17.0.0`), `^13.0.0` (`17.0.1`+) | — |
| `16.x` | `^16.0.0` | `^10.5.0` (dep) | `^6.0.5` | `^6.5.3 \|\| ^7.4.0` | `^12.0.0` | — |
| `7.6.x` | `^12.0.0` – `^16.0.0` | `^9.8.0` (dep) | `^6.0.0` | `~6.6.0 \|\| ^7.0.0` | `^9.9.0` – `^12.0.0` | — |

`—` in the TypeScript column means that AngularFire release did not declare a `typescript` peer dependency; follow the TypeScript version required by the matching Angular version.

## Notes

### `firebase` peer dependency (v22+)

Through AngularFire 21, `@angular/fire` declared `firebase` under `dependencies` (`dep`), so npm could install a second copy of the SDK alongside a different version in your app's `package.json`. Starting with AngularFire 22, `firebase` is a `peerDependency` (`peer`) instead, so your app declares and owns the single installed copy of `firebase`. See [Your app now owns the Firebase SDK](./version-22-upgrade.md#your-app-now-owns-the-firebase-sdk).

### Node.js

- **AngularFire 22** follows Angular 22's Node.js requirement: `^22.22.3 || ^24.15.0 || >=26.0.0` (Node.js 20 reached end of life on 2026-04-30).
- **Firebase JS SDK v13** (optional on AngularFire 22) declares `"node": ">=24.12.0"`, so Node.js 22 prints `EBADENGINE` warnings during installation if you opt into `firebase@^13.0.0`.
- For earlier AngularFire releases, follow the Node.js versions listed in [Angular's version compatibility guide](https://angular.dev/reference/versions).

### Firebase CLI (`firebase-tools`)

On AngularFire 22, `ng add` and `ng deploy` work with `firebase-tools` v14 or v15, except **Firebase App Hosting** deploys, which require `firebase-tools` `15.9.0` or later.

### Compatibility API (`@angular/fire/compat`)

The compatibility API ships in the same `@angular/fire` package and follows the exact same version compatibility matrix above. See [Compatibility Developer Guide](./compat.md#support-status).

### Upgrade guides

- [Upgrading to AngularFire 22](./version-22-upgrade.md)
- [Upgrading to AngularFire 21](./version-21-upgrade.md)
- [Upgrading to AngularFire 7](./version-7-upgrade.md)

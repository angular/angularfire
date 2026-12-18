/**
 * @fileoverview A Node module resolve hook for the jasmine run.
 *
 * The Node specs import `@angular/fire`, but nothing installs that package into `node_modules`:
 * the library under test is the fresh build in `dist/packages-dist`. Without help, Node's module
 * loader fails every such import with ERR_MODULE_NOT_FOUND. This hook steps in front of the
 * loader and points `@angular/fire` and `@angular/fire/<entry>` at the files the built package's
 * own `exports` map lists.
 *
 * A spec may also import library source directly. TypeScript emits such a file's relative imports
 * as the library writes them, with no file extension, which Node's ESM loader does not resolve.
 * For imports made from the compiled spec output, the hook adds `.js`.
 *
 * Every other import passes through untouched, including the library's own `firebase/app` import,
 * so the specs and the library share one copy of the Firebase SDK.
 *
 * Loaded by `jasmine-register-angular-fire.mjs`, which is what the `test:node` scripts preload.
 */

import { readFileSync } from 'node:fs';

const packageName = '@angular/fire';

let packageRoot;
let compiledSpecsRoot;
let exportsMap;

const loadableExtension = /\.(?:[cm]?js|json|node)$/;

/**
 * Reads the built package's `exports` map once. Called by the registering file, either directly
 * (`module.registerHooks`) or by Node with the `data` passed to `module.register`.
 * @param {{ packageRoot: string, compiledSpecsRoot: string }} data `packageRoot` is the `file:` URL
 * of `dist/packages-dist/` and `compiledSpecsRoot` the `file:` URL of `dist/out-tsc/jasmine/`.
 */
export function initialize(data) {
  packageRoot = data.packageRoot;
  compiledSpecsRoot = data.compiledSpecsRoot;
  exportsMap = JSON.parse(readFileSync(new URL('package.json', packageRoot), 'utf8')).exports;
}

/**
 * Says whether an import is a relative one without a file extension, made from the compiled spec
 * output. Imports made from `node_modules` are left alone because a CommonJS package may mean a
 * directory by such a specifier.
 * @param {string} specifier The import text, for example `./entry`.
 * @param {string | undefined} parentURL The `file:` URL of the importing file.
 * @returns {boolean} Whether the hook adds `.js` to the specifier.
 */
function isExtensionlessSourceImport(specifier, parentURL) {
  const relative = specifier.startsWith('./') || specifier.startsWith('../');
  return relative && !loadableExtension.test(specifier) && parentURL?.startsWith(compiledSpecsRoot) === true;
}

/**
 * Resolves `@angular/fire` and `@angular/fire/<entry>` to the built files, adds `.js` to an
 * extensionless relative import made from the compiled spec output, and leaves every other
 * specifier to Node. Throws when the built package has no such entry, so a typo in a spec's import
 * fails loudly instead of resolving to nothing.
 * @param {string} specifier The import text, for example `@angular/fire/app`.
 * @param {object} context Node's resolve context, passed through to `nextResolve`.
 * @param {Function} nextResolve Node's own resolver, for every other import.
 * @returns {{ url: string, shortCircuit: boolean }} The resolved file.
 */
export function resolve(specifier, context, nextResolve) {
  if (specifier !== packageName && !specifier.startsWith(`${packageName}/`)) {
    return nextResolve(isExtensionlessSourceImport(specifier, context.parentURL) ? `${specifier}.js` : specifier, context);
  }
  const subpath = specifier === packageName ? '.' : `./${specifier.slice(packageName.length + 1)}`;
  const mapped = exportsMap[subpath];
  // Node's rule: the first key, in the map's own order, that is an active condition or "default".
  const entry = typeof mapped === 'string'
    ? mapped
    : Object.entries(mapped ?? {}).find(([condition]) => condition === 'default' || context.conditions.includes(condition))?.[1];
  if (typeof entry !== 'string') {
    throw new Error(`The built ${packageName} has no "${subpath}" entry in its exports map, so "${specifier}" cannot be resolved for the Node specs.`);
  }
  // No format: Node reads it from the resolved file's extension, .mjs for the library and .json for its package.json.
  return { url: new URL(entry, packageRoot).href, shortCircuit: true };
}

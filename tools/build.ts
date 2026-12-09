import { spawn } from 'cross-spawn';
import { copy, outputFile, readJson, writeFile } from 'fs-extra';
import { join, resolve, sep } from 'path';
import { keys as tsKeys } from 'ts-transformer-keys';
import * as esbuild from "esbuild";
import type { ReplaceResult } from 'replace-in-file';
import * as ts from 'typescript';

enum LogLevel {
  "WARN" = 1,
  "VERBOSE" = 2,
};

interface OverrideOptions {
  exportName?: string;
  zoneWrap?: boolean;
  blockUntilFirst?: boolean;
  override?: boolean;
  logLevel?: LogLevel;
}

// `null` removes the wrapper, so the star export hands out the SDK's own function. Use `null` only for functions that schedule no work.
const firestoreOverrides = {
  addDoc: { logLevel: LogLevel.VERBOSE },
  aggregateFieldEqual: null,
  aggregateQuerySnapshotEqual: null,
  and: null,
  arrayRemove: null,
  arrayUnion: null,
  average: null,
  collection: null,
  collectionGroup: null,
  count: null,
  deleteDoc: { logLevel: LogLevel.VERBOSE },
  deleteField: null,
  doc: null,
  documentId: null,
  endAt: null,
  endBefore: null,
  increment: null,
  limit: null,
  limitToLast: null,
  maximum: null,
  memoryEagerGarbageCollector: null,
  memoryLocalCache: null,
  memoryLruGarbageCollector: null,
  minimum: null,
  namedQuery: { logLevel: LogLevel.VERBOSE },
  or: null,
  orderBy: null,
  persistentLocalCache: null,
  persistentMultipleTabManager: null,
  persistentSingleTabManager: null,
  query: null,
  queryEqual: null,
  refEqual: null,
  serverTimestamp: null,
  setDoc: { logLevel: LogLevel.VERBOSE },
  setLogLevel: null,
  snapshotEqual: null,
  startAfter: null,
  startAt: null,
  sum: null,
  updateDoc: { logLevel: LogLevel.VERBOSE },
  vector: null,
  where: null,
  writeBatch: { logLevel: LogLevel.VERBOSE },
};

/* Override keys the installed firebase's type declarations do not carry, which the generator
 * would otherwise read as typos. Keyed by entry point, but two entry points sharing one overrides
 * object share these names too, the way firestore and firestore/lite share firestoreOverrides.
 * At a version bump, drop a name from here but KEEP its override entry. */
const overridesFirebaseDoesNotDeclare: Record<string, string[]> = {};

type Overrides = Record<string, OverrideOptions | null>;

/* Must match observerKeys in src/zones.ts, which applies the same test at runtime. */
const observerMemberNames = ['next', 'error', 'complete', 'onNext', 'onErr', 'onComplete'];

const checkerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
  types: [],
};

/** The members of a union other than undefined, null and void, so an optional type is judged by what it can hold. */
const withoutEmptyTypes = (type: ts.Type): ts.Type[] =>
  (type.isUnion() ? type.types : [type])
    .filter(part => !(part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)));

const isCallable = (type: ts.Type) => withoutEmptyTypes(type).some(part => part.getCallSignatures().length > 0);

/** An object type, not a function, with at least one observer member that is a function. */
const isObserverShaped = (checker: ts.TypeChecker, type: ts.Type) =>
  withoutEmptyTypes(type).some(part => !isCallable(part) && observerMemberNames.some(memberName => {
    const member = part.getProperty(memberName);
    return member !== undefined && isCallable(checker.getTypeOfSymbol(member));
  }));

interface CheckedModule {
  checker: ts.TypeChecker;
  moduleSymbol: ts.Symbol;
}

/** Type-checks an in-memory file that imports `path`, to read that entry point's declarations. */
function checkModule(path: string): CheckedModule {
  // TypeScript reports file names with forward slashes, also on Windows.
  const fileName = join(process.cwd(), '__observer-check__.ts').split(sep).join('/');
  const source = ts.createSourceFile(fileName, `import * as checked from '${path}';\n`, ts.ScriptTarget.ES2022);
  const host = ts.createCompilerHost(checkerOptions);
  const getSourceFile = host.getSourceFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  host.getSourceFile = (requested, languageVersion) =>
    requested === fileName ? source : getSourceFile(requested, languageVersion);
  host.fileExists = requested => requested === fileName || fileExists(requested);
  const checker = ts.createProgram([fileName], checkerOptions, host).getTypeChecker();
  const importDeclaration = source.statements.find(ts.isImportDeclaration);
  const moduleSymbol = importDeclaration && checker.getSymbolAtLocation(importDeclaration.moduleSpecifier);
  if (!moduleSymbol) {
    throw new Error(`Could not read the type declarations of ${path} to find its observer parameters.`);
  }
  return { checker, moduleSymbol };
}

/** The exports of `path` with a parameter shaped like an observer, read from its type declarations. */
function exportsTakingAnObserver(path: string): Set<string> {
  const { checker, moduleSymbol } = checkModule(path);
  const takesAnObserver = (exported: ts.Symbol) => {
    const declared = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    return checker.getTypeOfSymbol(declared).getCallSignatures().some(signature =>
      signature.getParameters().some(parameter => isObserverShaped(checker, checker.getTypeOfSymbol(parameter))));
  };
  return new Set(checker.getExportsOfModule(moduleSymbol).filter(takesAnObserver).map(exported => exported.name));
}

function zoneWrapExports() {
  /* One overrides object can be applied to several entry points, so the keys it may legally name
   * are the union of their export lists. firestoreOverrides covers both firestore and
   * firestore/lite, and only firestore has persistentLocalCache and the rest. */
  const exportsSeenPerOverrides = new Map<Overrides, Set<string>>();
  const reexport = async (
    module: string,
    name: string,
    path: string,
    exports: string[],
    overrides: Overrides = {}
  ) => {
    const seen = exportsSeenPerOverrides.get(overrides) ?? new Set<string>();
    exports.forEach(exportName => seen.add(exportName));
    (overridesFirebaseDoesNotDeclare[path] ?? []).forEach(undeclared => seen.add(undeclared));
    exportsSeenPerOverrides.set(overrides, seen);
    const imported = await import(path);
    const toBeExported: [string, string, boolean][] = exports.sort().
      filter(it => !it.startsWith('_') && overrides[it] !== null && overrides[it]?.override !== true).
      map(importName => {
        const zoneWrap = typeof imported[importName] === 'function' &&
          // eslint-disable-next-line @typescript-eslint/prefer-string-starts-ends-with
          (overrides[importName]?.zoneWrap ?? importName[0] !== importName[0].toUpperCase());
        const exportName = overrides[importName]?.exportName ?? importName;
        return [importName, exportName, zoneWrap];
      });
    const zoneWrapped = toBeExported.filter(([, , zoneWrap]) => zoneWrap);
    const rawExport = toBeExported.filter(([, , zoneWrap]) => !zoneWrap);
    const overridden = Object.keys(overrides).filter(key => overrides[key]?.override);
    const isFirebaseSDK = path.startsWith('firebase/');
    const hasZoneWrappedFns = zoneWrapped.length > 0;
    const hasRawExportedFns = rawExport.length > 0;
    const hasOverridedFns = overridden.length > 0;
    const zoneWrappedImports = zoneWrapped.map(([importName]) => `${importName} as _${importName}`).join(',\n  ');
    const rawExportedFns = rawExport.map(([importName, exportName]) =>
      `${importName}${exportName === importName ? '' : `as ${exportName}`}`).join(',\n  ');
    const overriddenFns = overridden.join(',\n  ');
    /* The ɵzoneWrap arguments after the wrapped function, in order: blockUntilFirst, logLevel,
     * acceptsObserver. The arguments are positional, so a function that takes an observer gets
     * logLevel written out, as `undefined` when it has no override, to reach the observer flag. */
    const observerTakingExports = exportsTakingAnObserver(path);
    const zoneWrapArguments = (importName: string) => {
      const logLevel = overrides[importName]?.logLevel;
      const acceptsObserver = observerTakingExports.has(importName);
      return [
        `${overrides[importName]?.blockUntilFirst ?? true}`,
        ...(logLevel || acceptsObserver ? [`${logLevel ?? 'undefined'}`] : []),
        ...(acceptsObserver ? ['true'] : []),
      ].join(', ');
    };
    const exportedZoneWrappedFns = zoneWrapped.map(([importName, exportName]) =>
      `export const ${exportName} = ɵzoneWrap(_${importName}, ${zoneWrapArguments(importName)});`)
        .join('\n');
    const filePath = join(process.cwd(), 'src', `${module}/${name}.ts`);
    // TODO(davideast): Create a builder pattern for this file for readability
    const fileOutput = `// DO NOT MODIFY, this file is autogenerated by tools/build.ts
${isFirebaseSDK ? `export * from '${path}';\n` : ''}${hasZoneWrappedFns ? `import { ɵzoneWrap } from '@angular/fire';
import {
  ${zoneWrappedImports}
} from '${path}';
` : ''}${!isFirebaseSDK && hasRawExportedFns ? `
export {
  ${rawExportedFns}
} from '${path}';
` : ''}${hasOverridedFns ? `
export {
  ${overriddenFns}
} from './overrides';
` : ''}
${exportedZoneWrappedFns}
`;
    await writeFile(filePath, fileOutput);
  };
  const failOnUnrecognizedOverrides = () => {
    const unrecognized = [...exportsSeenPerOverrides].flatMap(([overrides, seen]) =>
      Object.keys(overrides).filter(key => !seen.has(key) && overrides[key]?.override !== true));
    if (unrecognized.length) {
      throw new Error(
        `Override keys their entry point does not declare: ${unrecognized.join(', ')}. ` +
        'Overrides are matched by name, so this one is silently ignored and the symbol keeps the ' +
        'default. Fix the spelling, move it to the right block, or add it to ' +
        'overridesFirebaseDoesNotDeclare.'
      );
    }
  };
  return Promise.all([
    reexport('ai', 'firebase', 'firebase/ai', tsKeys<typeof import('firebase/ai')>(), {
      // Unwrapped via the star export: no callback, returns the model object directly.
      getTemplateGenerativeModel: null,
    }),
    reexport('analytics', 'firebase', 'firebase/analytics', tsKeys<typeof import('firebase/analytics')>(), {
      isSupported: { blockUntilFirst: false },
      logEvent: { blockUntilFirst: false, logLevel: LogLevel.VERBOSE },
      setAnalyticsCollectionEnabled: { logLevel: LogLevel.VERBOSE },
      setConsent: { logLevel: LogLevel.VERBOSE },
      setCurrentScreen: { logLevel: LogLevel.VERBOSE },
      setDefaultEventParameters: { logLevel: LogLevel.VERBOSE },
      setUserId: { logLevel: LogLevel.VERBOSE },
      setUserProperties: { logLevel: LogLevel.VERBOSE },
    }),
    reexport('app', 'firebase', 'firebase/app', tsKeys<typeof import('firebase/app')>(), {
      // The callback runs only when an SDK logs: `blockUntilFirst: false` otherwise `ApplicationRef.isStable` may never become `true`.
      onLog: { blockUntilFirst: false, logLevel: LogLevel.WARN },
    }),
    reexport('app-check', 'firebase', 'firebase/app-check', tsKeys<typeof import('firebase/app-check')>(), {
      getLimitedUseToken: { logLevel: LogLevel.VERBOSE },
      // The callback runs only once a token is obtained, which a first visit may never request: `blockUntilFirst: false` otherwise `ApplicationRef.isStable` may never become `true`.
      onTokenChanged: { blockUntilFirst: false, logLevel: LogLevel.WARN },
    }),
    reexport('auth', 'rxfire', 'rxfire/auth', tsKeys<typeof import('rxfire/auth')>()),
    reexport('auth', 'firebase', 'firebase/auth', tsKeys<typeof import('firebase/auth')>(), {
      debugErrorMap: null,
      /* These 5 persistence entries MUST stay unwrapped. Though their type declarations
       * disagree, they are classes, and wrapping would replace them with ordinary functions
       * that throw when used with `new`. */
      inMemoryPersistence: null,
      browserCookiePersistence: null,
      browserLocalPersistence: null,
      browserSessionPersistence: null,
      indexedDBLocalPersistence: null,
      prodErrorMap: null,
      multiFactor: null,
      // Its callback fires only on a sign-in or sign-out, so blocking would keep `ApplicationRef.isStable` false.
      beforeAuthStateChanged: { blockUntilFirst: false },
      linkWithCredential: { logLevel: LogLevel.VERBOSE },
      linkWithPhoneNumber: { logLevel: LogLevel.VERBOSE },
      linkWithPopup: { logLevel: LogLevel.VERBOSE },
      linkWithRedirect: { logLevel: LogLevel.VERBOSE },
      signInAnonymously: { logLevel: LogLevel.VERBOSE },
      signInWithCredential: { logLevel: LogLevel.VERBOSE },
      signInWithCustomToken: { logLevel: LogLevel.VERBOSE },
      signInWithEmailAndPassword: { logLevel: LogLevel.VERBOSE },
      signInWithEmailLink: { logLevel: LogLevel.VERBOSE },
      signInWithPhoneNumber: { logLevel: LogLevel.VERBOSE },
      signInWithPopup: { logLevel: LogLevel.VERBOSE },
      signInWithRedirect: { logLevel: LogLevel.VERBOSE },
      signOut: { logLevel: LogLevel.VERBOSE },
      confirmPasswordReset: { logLevel: LogLevel.VERBOSE },
      deleteUser: { logLevel: LogLevel.VERBOSE },
      createUserWithEmailAndPassword: { logLevel: LogLevel.VERBOSE },
      fetchSignInMethodsForEmail: { logLevel: LogLevel.VERBOSE },
      getAdditionalUserInfo: { logLevel: LogLevel.VERBOSE },
      reauthenticateWithCredential: { logLevel: LogLevel.VERBOSE },
      reauthenticateWithPhoneNumber: { logLevel: LogLevel.VERBOSE },
      reauthenticateWithPopup: { logLevel: LogLevel.VERBOSE },
      reauthenticateWithRedirect: { logLevel: LogLevel.VERBOSE },
      reload : { logLevel: LogLevel.VERBOSE },
      revokeAccessToken: { logLevel: LogLevel.VERBOSE },
      sendEmailVerification: { logLevel: LogLevel.VERBOSE },
      sendPasswordResetEmail: { logLevel: LogLevel.VERBOSE },
      sendSignInLinkToEmail: { logLevel: LogLevel.VERBOSE },
      unlink: { logLevel: LogLevel.VERBOSE },
      updateCurrentUser: { logLevel: LogLevel.VERBOSE },
      updateEmail: { logLevel: LogLevel.VERBOSE },
      updatePassword: { logLevel: LogLevel.VERBOSE },
      updatePhoneNumber: { logLevel: LogLevel.VERBOSE },
      updateProfile: { logLevel: LogLevel.VERBOSE },
      useDeviceLanguage: { logLevel: LogLevel.VERBOSE },
      validatePassword: { logLevel: LogLevel.VERBOSE },
      verifyBeforeUpdateEmail: { logLevel: LogLevel.VERBOSE },
      verifyPasswordResetCode: { logLevel: LogLevel.VERBOSE },
    }),
    reexport('database', 'rxfire', 'rxfire/database', tsKeys<typeof import('rxfire/database')>(), {
      // These emit only on child events, which an empty node never produces: `blockUntilFirst: false` otherwise `ApplicationRef.isStable` may never become `true`.
      auditTrail: { blockUntilFirst: false, logLevel: LogLevel.WARN },
      stateChanges: { blockUntilFirst: false, logLevel: LogLevel.WARN },

      // Hand-written in `src/database/overrides.ts`, which determines `blockUntilFirst` per event.
      fromRef: { override: true },
    }),
    reexport('database', 'firebase', 'firebase/database', tsKeys<typeof import('firebase/database')>(), {
      child: { logLevel: LogLevel.VERBOSE },
      // The logger callback runs only when a live connection logs: `blockUntilFirst: false` otherwise `ApplicationRef.isStable` may never become `true`.
      enableLogging: { blockUntilFirst: false, logLevel: LogLevel.WARN },

      endAt: { logLevel: LogLevel.VERBOSE },
      endBefore: { logLevel: LogLevel.VERBOSE },
      equalTo: { logLevel: LogLevel.VERBOSE },
      increment: { logLevel: LogLevel.VERBOSE },
      limitToFirst: { logLevel: LogLevel.VERBOSE },
      limitToLast: { logLevel: LogLevel.VERBOSE },
      // The detach call never runs the callback it is given, and a child listener's callback first runs on a later change, or never on an empty node: `blockUntilFirst: false` otherwise `ApplicationRef.isStable` may never become `true`.
      off: { blockUntilFirst: false, logLevel: LogLevel.WARN },
      onChildAdded: { blockUntilFirst: false, logLevel: LogLevel.WARN },
      onChildChanged: { blockUntilFirst: false, logLevel: LogLevel.WARN },
      onChildMoved: { blockUntilFirst: false, logLevel: LogLevel.WARN },
      onChildRemoved: { blockUntilFirst: false, logLevel: LogLevel.WARN },

      orderByChild: { logLevel: LogLevel.VERBOSE },
      orderByKey: { logLevel: LogLevel.VERBOSE },
      orderByPriority: { logLevel: LogLevel.VERBOSE },
      orderByValue: { logLevel: LogLevel.VERBOSE },
      push: { logLevel: LogLevel.VERBOSE },
      query: { logLevel: LogLevel.VERBOSE },
      ref: { logLevel: LogLevel.VERBOSE },
      refFromURL: { logLevel: LogLevel.VERBOSE },
      remove: { logLevel: LogLevel.VERBOSE },
      serverTimestamp: null,
      set: { logLevel: LogLevel.VERBOSE },
      setPriority: { logLevel: LogLevel.VERBOSE },
      setWithPriority: { logLevel: LogLevel.VERBOSE },
      startAfter: { logLevel: LogLevel.VERBOSE },
      startAt: { logLevel: LogLevel.VERBOSE },
      update: { logLevel: LogLevel.VERBOSE },
    }),
    reexport('data-connect', 'firebase', 'firebase/data-connect', tsKeys<typeof import('firebase/data-connect')>(), {
      // Unwrapped via the star export: no callback, returns a plain settings value.
      makeMemoryCacheProvider: null,
      mutationRef: { logLevel: LogLevel.VERBOSE },
      queryRef: { logLevel: LogLevel.VERBOSE },
      toQueryRef: { logLevel: LogLevel.VERBOSE },
    }),
    reexport('firestore', 'rxfire', 'rxfire/firestore', tsKeys<typeof import('rxfire/firestore')>(), {
      doc: { exportName: 'docSnapshots' },
      collection: { exportName: 'collectionSnapshots' },
    }),
    reexport('firestore', 'firebase', 'firebase/firestore', tsKeys<typeof import('firebase/firestore')>(), firestoreOverrides),
    reexport('firestore/pipelines', 'firebase', 'firebase/firestore/pipelines', tsKeys<typeof import('firebase/firestore/pipelines')>()),
    reexport('functions', 'rxfire', 'rxfire/functions', ["httpsCallable"], {
      httpsCallable: { exportName: 'httpsCallableData' },
    }),
    reexport('functions', 'firebase', 'firebase/functions', tsKeys<typeof import('firebase/functions')>()),
    reexport('messaging', 'firebase', 'firebase/messaging', tsKeys<typeof import('firebase/messaging')>(), {
      isSupported: { blockUntilFirst: false },
      onMessage: { blockUntilFirst: false },
      // `blockUntilFirst: false` otherwise `ApplicationRef.isStable` may never become `true`.
      onRegistered: { blockUntilFirst: false },
      onUnregistered: { blockUntilFirst: false },
      deleteToken: { logLevel: LogLevel.VERBOSE },
      // Quiets the per-call log line, matching deleteToken above.
      unregister: { logLevel: LogLevel.VERBOSE },
    }),
    reexport('remote-config', 'rxfire', 'rxfire/remote-config', tsKeys<typeof import('rxfire/remote-config')>(), {
      getValue: { exportName: 'getValueChanges' },
      getString: { exportName: 'getStringChanges' },
      getNumber: { exportName: 'getNumberChanges' },
      getBoolean: { exportName: 'getBooleanChanges' },
      getAll: { exportName: 'getAllChanges' },
    }),
    reexport('remote-config', 'firebase', 'firebase/remote-config', tsKeys<typeof import('firebase/remote-config')>(), {
      isSupported: { blockUntilFirst: false },
      // The observer runs only when a fetched template differs from the active one, so it may never fire.
      onConfigUpdate: { blockUntilFirst: false, logLevel: LogLevel.WARN },
    }),
    reexport('storage', 'rxfire', 'rxfire/storage', tsKeys<typeof import('rxfire/storage')>(), {
      getDownloadURL: null,
      getMetadata: null,
      uploadBytesResumable: null,
      uploadString: null,
    }),
    reexport('storage', 'firebase', 'firebase/storage', tsKeys<typeof import('firebase/storage')>(), {
      deleteObject: { logLevel: LogLevel.VERBOSE },
      ref: { logLevel: LogLevel.VERBOSE },
      updateMetadata: { logLevel: LogLevel.VERBOSE },
    }),
    reexport('performance', 'rxfire', 'rxfire/performance', tsKeys<typeof import('rxfire/performance')>(), {
      getPerformance$: null,
      trace: null,
    }),
    reexport('performance', 'firebase', 'firebase/performance', tsKeys<typeof import('firebase/performance')>(), {
      trace: { logLevel: LogLevel.VERBOSE },
    }),
    reexport('firestore/lite', 'rxfire', 'rxfire/firestore/lite', tsKeys<typeof import('rxfire/firestore/lite')>(), {
      doc: { exportName: 'docSnapshots' },
      collection: { exportName: 'collectionSnapshots' },
    }),
    reexport('firestore/lite', 'firebase', 'firebase/firestore/lite', tsKeys<typeof import('firebase/firestore/lite')>(), firestoreOverrides),
    reexport('firestore/lite/pipelines', 'firebase', 'firebase/firestore/lite/pipelines', tsKeys<typeof import('firebase/firestore/lite/pipelines')>()),
  ]).then(failOnUnrecognizedOverrides);
}

const src = (...args: string[]) => join(process.cwd(), 'src', ...args);
const dest = (...args: string[]) => join(process.cwd(), 'dist', 'packages-dist', ...args);

const rootPackage = import(join(process.cwd(), 'package.json'));

async function replacePackageCoreVersion() {
  const root = await rootPackage;
  const replace = require('replace-in-file');
  const packageReplacements = await replace({
    files: dest('package.json'),
    from: 'ANGULARFIRE2_VERSION',
    to: root.version,
  });
  if (!packageReplacements.some((replacement: ReplaceResult) => replacement.hasChanged)) {
    throw new Error('No ANGULARFIRE2_VERSION placeholder found in the built package.json, so the package would ship with the placeholder as its version.');
  }
  const libraryReplacements = await replace({
    // Glob patterns need forward slashes even on Windows.
    files: `${dest().split(sep).join('/')}/**/*.mjs`,
    from: /ANGULARFIRE2_VERSION/g,
    to: root.version,
    // Zero matches should reach the guard below, not replace-in-file's generic rejection.
    allowEmptyPaths: true,
  });
  if (!libraryReplacements.some((replacement: ReplaceResult) => replacement.hasChanged)) {
    throw new Error('No ANGULARFIRE2_VERSION placeholder found in the built library bundles, so VERSION would ship with the placeholder.');
  }
  return [...packageReplacements, ...libraryReplacements];
}

async function writeVersionOverPlaceholder(root: { version: string }) {
  const replace = require('replace-in-file');
  const replacements = await replace({
    // Glob patterns need forward slashes even on Windows.
    files: `${dest('schematics').split(sep).join('/')}/**/*.js`,
    from: /ANGULARFIRE2_VERSION/g,
    to: root.version,
    // Zero matches should reach the guard below, not replace-in-file's generic rejection.
    allowEmptyPaths: true,
  });
  if (!replacements.some((replacement: ReplaceResult) => replacement.hasChanged)) {
    throw new Error('No ANGULARFIRE2_VERSION placeholder found in the compiled schematics — the version pin would ship disabled.');
  }
}

async function writeSchematicVersions() {
  const root = await rootPackage;
  const packagesPath = dest('schematics', 'versions.json');
  const dependencies = await readJson(src('schematics', 'versions.json'));
  // A missing version is dropped by JSON.stringify, so the package silently vanishes from the
  // manifests the schematics generate. Fail the build instead.
  const resolveVersion = (name: string): string => {
    const version = root.dependencies[name] || root.devDependencies[name];
    if (!version) {
      throw new Error(`No version resolved for ${name} in the root package.json, so the schematics would generate manifests without it.`);
    }
    return version;
  };
  Object.keys(dependencies.peerDependencies).forEach(name => {
    dependencies.peerDependencies[name].version = resolveVersion(name);
  });
  Object.keys(dependencies.firebaseFunctionsDependencies).forEach(name => {
    dependencies.firebaseFunctionsDependencies[name].version = resolveVersion(name);
  });
  await outputFile(packagesPath, JSON.stringify(dependencies, null, 2));
}

function spawnPromise(command: string, args: string[]) {
  return new Promise<void>((resolve, reject) => spawn(command, args, { stdio: 'inherit' }).on('close', code => {
    if (code === 0) {
      resolve()
    } else {
      reject('Build failed.');
    }
  })
  .on('error', reject));
}

// Path segments of each schematic entry point, relative to `schematics/` and without the file
// extension: esbuild compiles the `.ts` and loadCompiledSchematics requires the emitted `.js`.
const schematicEntryPoints = [
  ['deploy', 'actions'],
  ['deploy', 'builder'],
  ['add', 'index'],
  ['setup', 'index'],
  ['update', 'v7', 'index'],
  ['update', 'v21', 'index'],
  ['update', 'v22', 'index'],
];

const externalPackages = [
  "@angular-devkit/schematics",
  "@angular-devkit/architect",
  "@angular-devkit/core",
  "rxjs",
  "@schematics/angular",
  "firebase-tools",
  "typescript"
];

/* Allowed package subpaths for bundles. Each must be in that package's `exports` map, or the
 * schematics cannot load with any version of the package that has one. */
const exportedSubpaths = ['@angular-devkit/schematics/tasks', '@schematics/angular/utility', 'rxjs/operators'];
const isPackageSubpath = (path: string) => externalPackages.some(name => path.startsWith(`${name}/`));

/* The Angular CLI runs schematics through a loader that supplies @angular-devkit/* and
 * @schematics/* from its own copy, so the published manifest does not declare them. The deploy
 * builder is loaded by @angular-devkit/architect without that loader, so every package its bundles
 * require must be declared in src/package.json. */
const builderEntryPoints = schematicEntryPoints.filter(([first]) => first === 'deploy');
// The installed @types/node predates module.isBuiltin, so the list is read untyped.
const nodeModule: { builtinModules: string[] } = require('module');
const isNodeBuiltin = (importPath: string) => nodeModule.builtinModules.includes(importPath.replace(/^node:/, ''));
const packageNameOf = (importPath: string) =>
  importPath.split('/').slice(0, importPath.startsWith('@') ? 2 : 1).join('/');

async function compileSchematics() {
  await writeSchematicVersions();
  const sourceVersionsPath = resolve(src('schematics', 'versions.json'));
  const builtVersionsPath = resolve(dest('schematics', 'versions.json'));
  const { metafile } = await esbuild.build({
    entryPoints: schematicEntryPoints.map(segments => `${src('schematics', ...segments)}.ts`),
    format: "cjs",
    // turns out schematics don't support ESM, need to use webpack or shim these
    // format: "esm",
    // splitting: true,
    // outExtension: {".js": ".mjs"},
    bundle: true,
    minify: true,
    platform: "node",
    target: "es2016",
    external: externalPackages,
    alias: {
      "@angular-devkit/schematics/tasks/index.js": "@angular-devkit/schematics/tasks",
      "jsonc-parser": "jsonc-parser/lib/esm/main.js",
    },
    plugins: [{
      name: 'resolved-schematic-versions',
      setup(build) {
        build.onResolve({ filter: /(?:^|\/)versions\.json$/ }, args =>
          resolve(args.resolveDir, args.path) === sourceVersionsPath ? { path: builtVersionsPath } : null
        );
      },
    }],
    outdir: dest('schematics'),
    metafile: true,
  });
  const importersBySubpath = new Map<string, string[]>();
  for (const [importer, { imports }] of Object.entries(metafile.inputs)) {
    for (const { path } of imports.filter(entry => entry.external && isPackageSubpath(entry.path))) {
      importersBySubpath.set(path, [...(importersBySubpath.get(path) ?? []), importer]);
    }
  }
  const unlistedSubpaths = [...importersBySubpath.keys()].filter(subpath => !exportedSubpaths.includes(subpath));
  if (unlistedSubpaths.length) {
    const required = unlistedSubpaths.map(subpath => `\n  ${subpath}, imported by ${importersBySubpath.get(subpath)?.join(', ')}`);
    throw new Error(`The schematics require package paths that exportedSubpaths does not list:${required.join('')}\nAdd an alias in compileSchematics to a path the package exports, or, if the exports map in the newest published version lists the path (npm view <package>@next exports), add it to exportedSubpaths.`);
  }
  /* Every package the deploy builder bundles require at run time must be a dependency or peer of
   * the published package (src/package.json), because nothing else resolves them for the builder. */
  const publishedManifest = await readJson(src('package.json'));
  const declaredPackages = new Set([
    ...Object.keys(publishedManifest.dependencies ?? {}),
    ...Object.keys(publishedManifest.peerDependencies ?? {}),
  ]);
  const undeclaredInBuilder: string[] = [];
  for (const segments of builderEntryPoints) {
    /* Find the bundle esbuild wrote for this entry point. The metafile records entry points
     * relative to the working directory, so compare absolute paths. */
    const entryFile = `${src('schematics', ...segments)}.ts`;
    const outputs = Object.entries(metafile.outputs)
      .filter(([, output]) => output.entryPoint && resolve(output.entryPoint) === entryFile);
    if (outputs.length !== 1) {
      throw new Error(`Expected exactly one bundle for ${join(...segments)}, found ${outputs.length}. The builder dependency check cannot run.`);
    }
    /* The bundle's `imports` are the requires esbuild left in place (the externals). Each one must
     * be a Node builtin or belong to a declared package. */
    const [file, output] = outputs[0];
    for (const entry of output.imports) {
      if (entry.external && !isNodeBuiltin(entry.path) && !declaredPackages.has(packageNameOf(entry.path))) {
        undeclaredInBuilder.push(`\n  ${file} requires ${entry.path}`);
      }
    }
  }
  if (undeclaredInBuilder.length) {
    throw new Error(`The deploy builder bundles require packages that src/package.json does not declare:${undeclaredInBuilder.join('')}\n@angular-devkit/architect loads the builder outside the Angular CLI's schematic loader, which supplies @angular-devkit/* and @schematics/* to schematics only. Declare the package in src/package.json, or remove the import from the builder's import graph (a module-level import in a shared file is enough to pull it in).`);
  }
  await Promise.all([
    copy(src('schematics', 'builders.json'), dest('schematics', 'builders.json')),
    copy(src('schematics', 'collection.json'), dest('schematics', 'collection.json')),
    copy(src('schematics', 'migration.json'), dest('schematics', 'migration.json')),
    copy(src('schematics', 'deploy', 'schema.json'), dest('schematics', 'deploy', 'schema.json')),
    copy(src('schematics', 'add', 'schema.json'), dest('schematics', 'add', 'schema.json')),
    copy(src('schematics', 'setup', 'schema.json'), dest('schematics', 'setup', 'schema.json')),
  ]);
  await writeVersionOverPlaceholder(await rootPackage);
  await loadCompiledSchematics();
}

/**
 * Loads every compiled schematic entry point, so a bundle that cannot even be required fails the
 * build instead of shipping.
 */
async function loadCompiledSchematics() {
  const failures: string[] = [];
  for (const segments of schematicEntryPoints) {
    try {
      const loaded = require(`${dest('schematics', ...segments)}.js`);
      if (Object.keys(loaded).length === 0) {
        failures.push(`  ${join(...segments)}.js: loaded but exported nothing`);
      }
    } catch (error) {
      failures.push(`  ${join(...segments)}.js: ${error}`);
    }
  }
  if (failures.length) {
    throw new Error(`Compiled schematics failed to load:\n${failures.join('\n')}`);
  }
}

async function buildLibrary() {
  await zoneWrapExports();
  await spawnPromise('npx', ['ng', 'build']);
  await Promise.all([
    copy(join(process.cwd(), '.npmignore'), dest('.npmignore')),
    copy(join(process.cwd(), 'README.md'), dest('README.md')),
    compileSchematics(),
    replacePackageCoreVersion(),
  ]);
}

// Exported so `npm run generate` can run the code generation on its own.
export { zoneWrapExports };

if (require.main === module) {
  buildLibrary().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

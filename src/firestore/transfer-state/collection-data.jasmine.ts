/**
 * @fileoverview Node specs for `collectionData` with the transfer state, from the server's read to
 * the browser's. A spec plays both sides: a read through one Firestore instance writes the page's
 * JSON as a server render would, and a read through a second instance of the same project starts
 * from that JSON as a browser would. Both instances are offline, so every result comes from a
 * fixture or from a write the spec makes.
 */

import { APP_BOOTSTRAP_LISTENER, ApplicationRef, PLATFORM_ID, PendingTasks, TransferState, makeStateKey } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  Firestore, FirestoreDataConverter, Query, QuerySnapshot, collection, deleteDoc, disableNetwork, doc, getDocsFromCache,
  initializeFirestore, limitToLast, memoryLocalCache, namedQuery, orderBy, query, queryEqual, setDoc, terminate, where,
} from 'firebase/firestore';
import { Observable, Subject, Subscription, firstValueFrom, of } from 'rxjs';
import { rando } from '../../utils';
import { collectionData } from './collection-data';
import { PackagedQuery, QueryEntry, TransferStore } from './entry';
import { asciiBundle, loadPackagedQuery, rebuildQuery } from './packaging';
import { provideFirestoreTransferState } from './provider';
import { FIXTURE_PROJECT_ID } from './testing/fixtures';
import {
  ALL_NOTES_PACKAGED, NOTES_COLLECTION, NOTES_OF_CARNITAS_DATA, RECIPES_BY_TITLE_DATA, RECIPES_BY_TITLE_PACKAGED, RECIPES_COLLECTION,
  UPDATED_RECIPES_BY_TITLE_DATA, UPDATED_RECIPES_BY_TITLE_PACKAGED,
} from './testing/query-fixtures';
import { FIRESTORE_TRANSFER_STATE, FirestoreTransferStateOptions } from './token';

class Recipe {
  constructor(readonly title: string, readonly servings: number) {}
}

const recipeConverter: FirestoreDataConverter<Recipe> = {
  toFirestore: recipe => ({ title: recipe.title, servings: recipe.servings }),
  fromFirestore: snapshot => new Recipe(snapshot.data().title, snapshot.data().servings),
};

const RECIPE_IDS = ['carnitas', 'jalapeno', 'tamales'];

const recipesByTitle = (firestore: Firestore) => query(collection(firestore, RECIPES_COLLECTION), orderBy('title'));
const noRecipes = (firestore: Firestore) => query(collection(firestore, RECIPES_COLLECTION), where('servings', '>', 100));
const notesOfCarnitas = (firestore: Firestore) => collection(firestore, RECIPES_COLLECTION, 'carnitas', NOTES_COLLECTION);

function transferStateFromJson(json: string): TransferState {
  const transferState = new TransferState();
  const store: Record<string, unknown> = JSON.parse(json);
  for (const rawKey of Object.keys(store)) {
    transferState.set(makeStateKey<unknown>(rawKey), store[rawKey]);
  }
  return transferState;
}

function configure(platform: 'server' | 'browser', transferState: TransferState, options?: FirestoreTransferStateOptions | 'no provider') {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: PLATFORM_ID, useValue: platform },
      { provide: TransferState, useValue: transferState },
      ...(options === 'no provider' ? [] : [provideFirestoreTransferState(options)]),
    ],
  });
}

/** The query entries a page's JSON, or a server's TransferState, carries. */
function savedQueries(page: string | TransferState): QueryEntry[] {
  const store: TransferStore | undefined = JSON.parse(typeof page === 'string' ? page : page.toJson())['@angular/fire/firestore'];
  return store?.queries ?? [];
}

/** The page JSON with every query entry relabeled as answered by the backend. */
function asAnsweredByTheBackend(json: string): string {
  const page: Record<string, TransferStore | undefined> = JSON.parse(json);
  for (const entry of page['@angular/fire/firestore']?.queries ?? []) {
    entry.fromCache = false;
  }
  return JSON.stringify(page);
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 100));

describe('collectionData with transfer state', () => {
  // Two apps on one project and the default database, as a server and a browser are.
  const serverApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `collection-data-server-${rando()}`);
  const browserApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `collection-data-browser-${rando()}`);

  let serverFirestore: Firestore;
  let browserFirestore: Firestore;
  let warn: jasmine.Spy;
  let opened: Subscription;

  beforeEach(async () => {
    serverFirestore = initializeFirestore(serverApp, { localCache: memoryLocalCache() });
    await disableNetwork(serverFirestore);
    await loadPackagedQuery(serverFirestore, RECIPES_BY_TITLE_PACKAGED);
    await loadPackagedQuery(serverFirestore, ALL_NOTES_PACKAGED);
    browserFirestore = initializeFirestore(browserApp, { localCache: memoryLocalCache() });
    await disableNetwork(browserFirestore);
    warn = spyOn(console, 'warn');
    opened = new Subscription();
  });
  afterEach(async () => {
    // Closed here and not in each spec, because terminate() sends an error to every listener a failed spec left attached.
    opened.unsubscribe();

    TestBed.resetTestingModule();
    await terminate(serverFirestore);
    await terminate(browserFirestore);
  });
  afterAll(async () => {
    await deleteApp(serverApp);
    await deleteApp(browserApp);
  });

  /** Subscribes inside the TestBed's injection context and returns the arrays the read's values and errors land in. */
  function collect<Value>(read: () => Observable<Value>): { values: Value[]; errors: unknown[] } {
    const collected: { values: Value[]; errors: unknown[] } = { values: [], errors: [] };
    opened.add(TestBed.runInInjectionContext(() => read().subscribe({
      next: value => collected.values.push(value),
      error: error => collected.errors.push(error),
    })));
    return collected;
  }

  /**
   * Runs one server read up to its first value and returns the page JSON. The server is offline
   * here, so its cache answers and each entry says so. `answeredBy: 'the backend'` relabels the
   * entries as a server that reached the backend writes them.
   */
  async function render(
    options: FirestoreTransferStateOptions | 'no provider',
    readOptions: { transferState?: boolean } = { transferState: true },
    build: (firestore: Firestore) => Query = recipesByTitle,
    answeredBy: 'the backend' | 'the cache' = 'the backend',
  ): Promise<string> {
    const state = new TransferState();
    configure('server', state, options);
    await TestBed.runInInjectionContext(() => firstValueFrom(collectionData(build(serverFirestore), readOptions)));
    return answeredBy === 'the cache' ? state.toJson() : asAnsweredByTheBackend(state.toJson());
  }

  /** What a page's first query entry would give the browser, or undefined when the page carries none. */
  function savedData(page: string | TransferState): unknown {
    const packaged: PackagedQuery | undefined = savedQueries(page)[0]?.packaged;
    return packaged ? rebuildQuery(recipesByTitle(browserFirestore), packaged).docs.map(document => document.data()) : undefined;
  }

  /** Every transfer note the spec's reads produced. */
  const transferNotes = () => warn.calls.allArgs().map(([message]) => String(message)).filter(message => message.includes('transferState:'));

  it('server writes the entry, browser paints it synchronously, then drops the listener\'s repeats of it', async () => {
    const json = await render({});
    expect(savedQueries(json).length).toBe(1);

    configure('browser', transferStateFromJson(json), {});
    const { values } = collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    // Read before any await: a value here arrived inside subscribe().
    expect(values).toEqual([RECIPES_BY_TITLE_DATA]);

    await settle();
    expect(values).toEqual([RECIPES_BY_TITLE_DATA]);
    const cached = await getDocsFromCache(recipesByTitle(browserFirestore));
    expect(cached.docs.map(document => document.data())).toEqual(RECIPES_BY_TITLE_DATA);
    expect(warn).not.toHaveBeenCalled();
  });

  it('loads the result into the cache together with its query, which is what lets the listener continue from the server\'s read', async () => {
    const json = await render({});
    configure('browser', transferStateFromJson(json), {});
    collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    await settle();

    const loaded = await namedQuery(browserFirestore, savedQueries(json)[0].packaged.bundleName);
    expect(loaded !== null && queryEqual(loaded, recipesByTitle(browserFirestore))).toBe(true);
  });

  it('shows a result the server\'s own cache answered and does not load it, so the listener asks the backend for the whole result', async () => {
    const json = await render({}, { transferState: true }, recipesByTitle, 'the cache');
    expect(savedQueries(json).map(entry => entry.fromCache)).toEqual([true]);

    configure('browser', transferStateFromJson(json), {});
    const { values } = collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    expect(values).toEqual([RECIPES_BY_TITLE_DATA]);

    await settle();
    expect(await namedQuery(browserFirestore, savedQueries(json)[0].packaged.bundleName)).toBeNull();
    expect((await getDocsFromCache(recipesByTitle(browserFirestore))).size).toBe(0);
  });

  it('records that the backend answered a result', async () => {
    const state = new TransferState();
    configure('server', state, {});
    const release = TestBed.inject(PendingTasks).add();
    const answered = await getDocsFromCache(recipesByTitle(serverFirestore));
    // Offline, every result comes from the cache. This one is relabeled as the backend's answer.
    Reflect.set(answered.metadata, 'fromCache', false);

    opened.add(TestBed.inject(FIRESTORE_TRANSFER_STATE).saveQueryUntilStable(of(answered)).subscribe());
    expect(savedQueries(state).map(entry => entry.fromCache)).toEqual([false]);
    release();
  });

  describe('on a server whose own cache answers before the backend', () => {
    let state: TransferState;
    let live: Subject<QuerySnapshot>;
    let fromServerCache: QuerySnapshot;

    /** Whether the application reports stable at this moment, which is when Angular would turn the page into HTML. */
    function isStable(): boolean {
      let stable = false;
      TestBed.inject(ApplicationRef).isStable.subscribe(value => { stable = value; }).unsubscribe();
      return stable;
    }

    const read = () => TestBed.inject(FIRESTORE_TRANSFER_STATE).saveQueryUntilStable(live);

    beforeEach(async () => {
      state = new TransferState();
      configure('server', state, {});
      live = new Subject<QuerySnapshot>();
      fromServerCache = await getDocsFromCache(recipesByTitle(serverFirestore));
    });

    it('holds the render open until the backend confirms the result, and saves that one', async () => {
      const delivered: unknown[] = [];
      opened.add(read().subscribe(snapshot => delivered.push(snapshot.docs.map(document => document.data()))));
      live.next(fromServerCache);
      await settle();
      expect(isStable()).toBe(false);

      await loadPackagedQuery(serverFirestore, UPDATED_RECIPES_BY_TITLE_PACKAGED);
      const confirmed = await getDocsFromCache(recipesByTitle(serverFirestore));
      // Offline, every result comes from the cache. This one is relabeled as the backend's answer.
      Reflect.set(confirmed.metadata, 'fromCache', false);
      live.next(confirmed);
      await settle();
      expect(isStable()).toBe(true);
      expect(delivered).toEqual([RECIPES_BY_TITLE_DATA, UPDATED_RECIPES_BY_TITLE_DATA]);
      expect(savedData(state)).toEqual(UPDATED_RECIPES_BY_TITLE_DATA);
      expect(savedQueries(state).map(entry => entry.fromCache)).toEqual([false]);
    });

    it('stops waiting after two seconds, and saves the cache\'s result marked as such', async () => {
      opened.add(read().subscribe());
      live.next(fromServerCache);
      await new Promise(resolve => setTimeout(resolve, 1_500));
      expect(isStable()).toBe(false);

      await new Promise(resolve => setTimeout(resolve, 700));
      expect(isStable()).toBe(true);
      expect(savedData(state)).toEqual(RECIPES_BY_TITLE_DATA);
      expect(savedQueries(state).map(entry => entry.fromCache)).toEqual([true]);
    });

    it('stops waiting when the read fails', async () => {
      opened.add(read().subscribe({ error: () => undefined }));
      live.next(fromServerCache);
      live.error(new Error('permission-denied'));
      await settle();
      expect(isStable()).toBe(true);
    });

    it('stops waiting when the reader leaves after one value', async () => {
      const first = firstValueFrom(read());
      live.next(fromServerCache);
      expect(await first).toBe(fromServerCache);
      await settle();
      expect(isStable()).toBe(true);
    });
  });

  it('removes the entry of a read that fails after a result, while the application is not yet stable', async () => {
    const state = new TransferState();
    configure('server', state, {});
    const release = TestBed.inject(PendingTasks).add();
    const live = new Subject<QuerySnapshot>();
    const errors: unknown[] = [];
    opened.add(TestBed.inject(FIRESTORE_TRANSFER_STATE).saveQueryUntilStable(live).subscribe({ error: error => errors.push(error) }));
    live.next(await getDocsFromCache(recipesByTitle(serverFirestore)));
    expect(savedQueries(state).length).toBe(1);

    live.error(new Error('permission-denied'));
    expect(errors.length).toBe(1);
    expect(savedQueries(state)).toEqual([]);
    release();
  });

  it('delivers the transferred documents again when the live result returns to them after a different one', async () => {
    configure('browser', transferStateFromJson(await render({})), {});
    const { values } = collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    await settle();
    // Two local writes while offline: a recipe enters the result and leaves it again. Their promises never settle offline.
    setDoc(doc(browserFirestore, RECIPES_COLLECTION, 'birria'), { title: 'Birria', servings: 6 }).catch(() => undefined);

    await settle();
    deleteDoc(doc(browserFirestore, RECIPES_COLLECTION, 'birria')).catch(() => undefined);

    await settle();
    expect(values).toEqual([RECIPES_BY_TITLE_DATA, [{ title: 'Birria', servings: 6 }, ...RECIPES_BY_TITLE_DATA], RECIPES_BY_TITLE_DATA]);
  });

  it('keeps each query\'s entry its own when one query is refused and another saves again', async () => {
    const state = new TransferState();
    configure('server', state, {});
    const release = TestBed.inject(PendingTasks).add();
    collect(() => collectionData(notesOfCarnitas(serverFirestore), { transferState: true }));
    collect(() => collectionData(recipesByTitle(serverFirestore), { transferState: true }));
    await settle();
    expect(savedQueries(state).length).toBe(2);
    // A local write while offline leaves the notes' next result with a pending write, which cannot be packaged.
    setDoc(doc(serverFirestore, RECIPES_COLLECTION, 'carnitas', NOTES_COLLECTION, 'third'), { text: 'Crisp it', starred: false }).catch(() => undefined);

    await settle();
    await loadPackagedQuery(serverFirestore, UPDATED_RECIPES_BY_TITLE_PACKAGED);
    await settle();
    expect(savedQueries(state).length).toBe(1);
    expect(savedData(state)).toEqual(UPDATED_RECIPES_BY_TITLE_DATA);
    release();
  });

  it('gives every read of the query its value inside subscribe(), each with its own converter and idField', async () => {
    configure('browser', transferStateFromJson(await render({})), {});
    const plain = collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true, idField: 'id' }));
    const converted = collect(() => collectionData(recipesByTitle(browserFirestore).withConverter(recipeConverter), { transferState: true }));
    expect(plain.values).toEqual([RECIPES_BY_TITLE_DATA.map((data, index) => ({ ...data, id: RECIPE_IDS[index] }))]);
    expect(converted.values).toEqual([RECIPES_BY_TITLE_DATA.map(data => new Recipe(data.title, data.servings))]);
    expect(converted.values[0].every(recipe => recipe instanceof Recipe)).toBe(true);

    await settle();
    expect(plain.values.length).toBe(1);
    expect(converted.values.length).toBe(1);
  });

  it('transfers one entry for two server reads of the same query', async () => {
    const state = new TransferState();
    configure('server', state, {});
    await TestBed.runInInjectionContext(() => Promise.all([
      firstValueFrom(collectionData(recipesByTitle(serverFirestore), { transferState: true })),
      firstValueFrom(collectionData(recipesByTitle(serverFirestore).withConverter(recipeConverter), { transferState: true })),
    ]));
    expect(savedQueries(state).length).toBe(1);
  });

  it('does not serve a query\'s entry to a different query', async () => {
    configure('browser', transferStateFromJson(await render({})), {});
    const other = query(collection(browserFirestore, RECIPES_COLLECTION), orderBy('title'), where('title', '>=', 'D'));
    const { values } = collect(() => collectionData(other, { transferState: true }));
    expect(values).toEqual([]);
    expect(transferNotes()).toEqual([
      '@angular/fire/firestore transferState: no TransferState entry for a query. The server did not transfer this read, or its query held other values than this one, the current time for example',
    ]);
  });

  it('ignores an entry older than the maxAge the app sets', async () => {
    const page = JSON.parse(await render({}));
    page['@angular/fire/firestore'].queries[0].createdAt -= 60_000;
    configure('browser', transferStateFromJson(JSON.stringify(page)), { maxAge: 30_000 });
    const { values } = collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    expect(values).toEqual([]);
    expect(transferNotes()).toEqual([
      '@angular/fire/firestore transferState: the TransferState entry for a query is older than maxAge, ignoring it',
    ]);
  });

  it('does not serve an empty result to the same query on another database', async () => {
    configure('browser', transferStateFromJson(await render({}, { transferState: true }, noRecipes)), {});
    const otherApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `collection-data-other-${rando()}`);
    const otherDatabase = initializeFirestore(otherApp, { localCache: memoryLocalCache() }, 'other');
    await disableNetwork(otherDatabase);
    const { values } = collect(() => collectionData(noRecipes(otherDatabase), { transferState: true }));
    // Read before any await: an entry served here would have arrived inside subscribe().
    expect(values).toEqual([]);

    opened.unsubscribe();
    opened = new Subscription();
    await deleteApp(otherApp);
  });

  it('does not serve an empty result to the same query on another project', async () => {
    configure('browser', transferStateFromJson(await render({}, { transferState: true }, noRecipes)), {});
    const otherApp = initializeApp({ projectId: 'another-project' }, `collection-data-other-project-${rando()}`);
    const otherProject = initializeFirestore(otherApp, { localCache: memoryLocalCache() });
    await disableNetwork(otherProject);
    const { values } = collect(() => collectionData(noRecipes(otherProject), { transferState: true }));
    // Read before any await: an entry served here would have arrived inside subscribe().
    expect(values).toEqual([]);

    opened.unsubscribe();
    opened = new Subscription();
    await deleteApp(otherApp);
  });

  it('reports a query\'s entry that no read consumed when the serving window closes', async () => {
    configure('browser', transferStateFromJson(await render({})), {});
    for (const listener of TestBed.inject(APP_BOOTSTRAP_LISTENER, [])) {
      Reflect.apply(listener, undefined, []);
    }
    await TestBed.inject(ApplicationRef).whenStable();
    await settle();
    expect(transferNotes()).toEqual([
      '@angular/fire/firestore transferState: 1 TransferState entries were never consumed: query results (1). The read did not run before the application stabilized, ran outside an injection context, or built a query with other values than the server\'s',
    ]);
  });

  it('ignores an entry it cannot rebuild, and the read stays an ordinary live read', async () => {
    const page = JSON.parse(await render({}));
    page['@angular/fire/firestore'].queries[0].packaged.bundle = '12{"broken":tru';
    configure('browser', transferStateFromJson(JSON.stringify(page)), {});
    const { values, errors } = collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    expect(values).toEqual([]);
    expect(errors).toEqual([]);
    expect(transferNotes()[0]).toContain('could not rebuild a query\'s TransferState entry, ignoring it');

    for (const listener of TestBed.inject(APP_BOOTSTRAP_LISTENER, [])) {
      Reflect.apply(listener, undefined, []);
    }
    await TestBed.inject(ApplicationRef).whenStable();
    await settle();
    // The read did ask for its entry, so the entry is not reported as one no read consumed.
    expect(transferNotes().some(note => note.includes('never consumed'))).toBe(false);
  });

  it('lets a newer live result through after the paint', async () => {
    const json = await render({});
    // A previous session left a newer result in the browser's cache.
    await loadPackagedQuery(browserFirestore, UPDATED_RECIPES_BY_TITLE_PACKAGED);

    configure('browser', transferStateFromJson(json), {});
    const { values } = collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    expect(values).toEqual([RECIPES_BY_TITLE_DATA]);
    await settle();
    expect(values).toEqual([RECIPES_BY_TITLE_DATA, UPDATED_RECIPES_BY_TITLE_DATA]);
  });

  it('transfers an empty result as an empty array', async () => {
    const json = await render({}, { transferState: true }, noRecipes);
    expect(savedQueries(json).length).toBe(1);

    configure('browser', transferStateFromJson(json), {});
    const { values } = collect(() => collectionData(noRecipes(browserFirestore), { transferState: true }));
    expect(values).toEqual([[]]);

    await settle();
    expect(values).toEqual([[]]);
  });

  it('does not load an empty result into a cache that still holds documents from an earlier visit', async () => {
    // A server that finds the collection empty.
    const emptyApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `collection-data-empty-${rando()}`);
    const emptyServer = initializeFirestore(emptyApp, { localCache: memoryLocalCache() });
    await disableNetwork(emptyServer);
    const state = new TransferState();
    configure('server', state, {});
    const rendered = await TestBed.runInInjectionContext(() => firstValueFrom(collectionData(recipesByTitle(emptyServer), { transferState: true })));
    expect(rendered).toEqual([]);
    const json = state.toJson();
    await deleteApp(emptyApp);

    await loadPackagedQuery(browserFirestore, RECIPES_BY_TITLE_PACKAGED);
    configure('browser', transferStateFromJson(json), {});
    const { values } = collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    expect(values).toEqual([[]]);

    await settle();
    // An empty result holds no documents and no read time for the listener to continue from.
    expect(await namedQuery(browserFirestore, savedQueries(json)[0].packaged.bundleName)).toBeNull();

    // The cache's documents are older than the server's finding that the query matches nothing.
    expect(values).toEqual([[]]);
  });

  it('starts a later subscription from the current result, not from the TransferState entry', async () => {
    configure('browser', transferStateFromJson(await render({})), {});
    const read = TestBed.runInInjectionContext(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    const first: unknown[] = [];
    opened.add(read.subscribe(value => first.push(value)));
    expect(first).toEqual([RECIPES_BY_TITLE_DATA]);

    // Angular calls these once the root component is bootstrapped. TransferState entries stop being served at the next stable report.
    for (const listener of TestBed.inject(APP_BOOTSTRAP_LISTENER, [])) {
      Reflect.apply(listener, undefined, []);
    }

    await settle();
    await TestBed.inject(ApplicationRef).whenStable();
    await loadPackagedQuery(browserFirestore, UPDATED_RECIPES_BY_TITLE_PACKAGED);
    await settle();
    expect(first).toEqual([RECIPES_BY_TITLE_DATA, UPDATED_RECIPES_BY_TITLE_DATA]);

    const second: unknown[] = [];
    opened.add(read.subscribe(value => second.push(value)));
    expect(second).toEqual([]);
    await settle();
    expect(second).toEqual([UPDATED_RECIPES_BY_TITLE_DATA]);

    // The first read consumed the page's one entry, so nothing is reported as never consumed.
    expect(transferNotes()).toEqual([]);
  });

  it('does nothing without the provider', async () => {
    const state = new TransferState();
    configure('server', state, 'no provider');
    await TestBed.runInInjectionContext(() => firstValueFrom(collectionData(recipesByTitle(serverFirestore), { transferState: true })));
    expect(state.isEmpty).toBe(true);

    // The page carries an entry, and without the provider nothing may read it.
    configure('browser', transferStateFromJson(await render({})), 'no provider');
    const { values } = collect(() => collectionData(recipesByTitle(browserFirestore), { transferState: true }));
    expect(values).toEqual([]);
  });

  it('does nothing when the read does not opt in', async () => {
    const state = new TransferState();
    configure('server', state, {});
    await TestBed.runInInjectionContext(() => firstValueFrom(collectionData(recipesByTitle(serverFirestore))));
    expect(state.isEmpty).toBe(true);
  });

  it('automatic mode transfers unless the read opts out', async () => {
    expect(savedQueries(await render({ transferState: true }, {})).length).toBe(1);
    const state = new TransferState();
    configure('server', state, { transferState: true });
    await TestBed.runInInjectionContext(() => firstValueFrom(collectionData(recipesByTitle(serverFirestore), { transferState: false })));
    expect(state.isEmpty).toBe(true);
  });

  it('delivers and saves a later result while the application is not yet stable', async () => {
    const state = new TransferState();
    configure('server', state, {});
    // Something slower than the read (another read, an HTTP call) keeps the render open.
    const release = TestBed.inject(PendingTasks).add();

    const { values } = collect(() => collectionData(recipesByTitle(serverFirestore), { transferState: true }));
    await settle();
    // A newer result loaded into the cache makes the attached listener emit it, with no pending writes.
    await loadPackagedQuery(serverFirestore, UPDATED_RECIPES_BY_TITLE_PACKAGED);

    await settle();
    expect(values).toEqual([RECIPES_BY_TITLE_DATA, UPDATED_RECIPES_BY_TITLE_DATA]);
    expect(savedQueries(state).length).toBe(1);
    expect(savedData(state)).toEqual(UPDATED_RECIPES_BY_TITLE_DATA);
    release();
  });

  it('neither delivers nor saves a result that arrives after the application reported stable', async () => {
    const state = new TransferState();
    configure('server', state, {});
    const { values } = collect(() => collectionData(recipesByTitle(serverFirestore), { transferState: true }));
    await settle();
    await TestBed.inject(ApplicationRef).whenStable();
    await loadPackagedQuery(serverFirestore, UPDATED_RECIPES_BY_TITLE_PACKAGED);
    await settle();
    expect(values).toEqual([RECIPES_BY_TITLE_DATA]);
    expect(savedData(state)).toEqual(RECIPES_BY_TITLE_DATA);
  });

  it('drops the entry when a later result has pending writes, which cannot be packaged', async () => {
    const state = new TransferState();
    configure('server', state, {});
    const release = TestBed.inject(PendingTasks).add();
    const { values } = collect(() => collectionData(recipesByTitle(serverFirestore), { transferState: true }));
    await settle();
    expect(savedData(state)).toEqual(RECIPES_BY_TITLE_DATA);
    // A local write while offline makes the listener emit again. Its promise never settles offline.
    setDoc(doc(serverFirestore, RECIPES_COLLECTION, 'carnitas'), { title: 'Carnitas', servings: 9 }).catch(() => undefined);

    await settle();
    expect(values.length).toBe(2);
    expect(values[1][0]).toEqual({ title: 'Carnitas', servings: 9 });
    expect(savedQueries(state)).toEqual([]);
    expect(transferNotes().some(note => note.includes('pending writes'))).toBe(true);
    release();
  });

  it('transfers a query on a subcollection to that query alone', async () => {
    const json = await render({}, { transferState: true }, notesOfCarnitas);
    expect(savedQueries(json).length).toBe(1);

    configure('browser', transferStateFromJson(json), {});
    const own = collect(() => collectionData(notesOfCarnitas(browserFirestore), { transferState: true }));
    const topLevel = collect(() => collectionData(collection(browserFirestore, NOTES_COLLECTION), { transferState: true }));
    const otherParent = collect(() => collectionData(collection(browserFirestore, RECIPES_COLLECTION, 'jalapeno', NOTES_COLLECTION), { transferState: true }));
    // Read before any await: a value here arrived inside subscribe().
    expect(own.values).toEqual([NOTES_OF_CARNITAS_DATA]);
    expect(topLevel.values).toEqual([]);
    expect(otherParent.values).toEqual([]);

    await settle();
    const loaded = await namedQuery(browserFirestore, savedQueries(json)[0].packaged.bundleName);
    expect(loaded !== null && queryEqual(loaded, notesOfCarnitas(browserFirestore))).toBe(true);
  });

  it('leaves a subcollection query with an empty result an ordinary live read, and says why', async () => {
    const noNotes = (firestore: Firestore) => query(notesOfCarnitas(firestore), where('text', '==', 'no such note'));
    const json = await render({}, { transferState: true }, noNotes);
    expect(savedQueries(json)).toEqual([]);
    expect(transferNotes()).toEqual([
      '@angular/fire/firestore transferState: not transferring a query: its serialized form holds a different query. limitToLast(), an and() of plain where() filters and a subcollection query with an empty result are among the queries not transferred',
    ]);
  });

  it('leaves a limitToLast() query an ordinary live read', async () => {
    const lastTwo = (firestore: Firestore) => query(collection(firestore, RECIPES_COLLECTION), orderBy('title'), limitToLast(2));
    const state = new TransferState();
    configure('server', state, {});
    const value = await TestBed.runInInjectionContext(() => firstValueFrom(collectionData(lastTwo(serverFirestore), { transferState: true })));
    expect(value).toEqual(RECIPES_BY_TITLE_DATA.slice(1));
    expect(savedQueries(state)).toEqual([]);
  });

  it('gives a TransferState read the values rxfire\'s own collectionData gives', async () => {
    const variants: { idField?: 'id' }[] = [{}, { idField: 'id' }];
    const builds: ((firestore: Firestore) => Query<any>)[] = [
      recipesByTitle,
      firestore => recipesByTitle(firestore).withConverter(recipeConverter),
      noRecipes,
    ];
    for (const build of builds) {
      for (const variant of variants) {
        const state = new TransferState();
        configure('server', state, {});
        const first = (readOptions: { idField?: 'id'; transferState?: boolean }) =>
          TestBed.runInInjectionContext(() => firstValueFrom(collectionData(build(serverFirestore), readOptions)));
        // Without the option the read goes to rxfire's collectionData. With it, to the one built from rxfire's fromRef and snapToData.
        const fromRxfire = await first(variant);

        const rebuilt = await first({ ...variant, transferState: true });
        expect(rebuilt).toEqual(fromRxfire);
        // A converter's class instance has to survive on both paths.
        expect(rebuilt.map(value => Object.getPrototypeOf(value))).toEqual(fromRxfire.map(value => Object.getPrototypeOf(value)));

        // The browser's first value takes a third path, through the result rebuilt from the TransferState entry.
        configure('browser', transferStateFromJson(state.toJson()), {});
        const { values } = collect(() => collectionData(build(browserFirestore), { ...variant, transferState: true }));
        expect(values.length).toBe(1);
        expect(values[0]).toEqual(fromRxfire);
        expect(values[0].map(value => Object.getPrototypeOf(value))).toEqual(fromRxfire.map(value => Object.getPrototypeOf(value)));
        opened.unsubscribe();
        opened = new Subscription();
      }
    }
  });

  it('emits as often as rxfire\'s own collectionData when a pending write changes only metadata', async () => {
    configure('server', new TransferState(), {});
    const release = TestBed.inject(PendingTasks).add();
    const fromRxfire = collect(() => collectionData(recipesByTitle(serverFirestore)));
    const rebuilt = collect(() => collectionData(recipesByTitle(serverFirestore), { transferState: true }));
    await settle();
    // Writes the data the document already holds, so the next result differs only in its pending write.
    setDoc(doc(serverFirestore, RECIPES_COLLECTION, 'tamales'), RECIPES_BY_TITLE_DATA[2]).catch(() => undefined);

    await settle();

    expect(rebuilt.values.length).toBeGreaterThan(1);
    expect(rebuilt.values).toEqual(fromRxfire.values);
    release();
  });

  it('stays a normal live read outside an injection context', async () => {
    const state = new TransferState();
    configure('server', state, { transferState: true });
    const value = await firstValueFrom(collectionData(recipesByTitle(serverFirestore)));
    expect(value).toEqual(RECIPES_BY_TITLE_DATA);
    expect(state.isEmpty).toBe(true);
  });

  it('says why when a read asks for the transfer outside an injection context', async () => {
    configure('server', new TransferState(), {});
    await firstValueFrom(collectionData(recipesByTitle(serverFirestore), { transferState: true }));
    await firstValueFrom(collectionData(collection(serverFirestore, RECIPES_COLLECTION), { transferState: true }));
    expect(transferNotes()).toEqual([
      '@angular/fire/firestore transferState: not transferring a query: collectionData was called outside an injection context',
      `@angular/fire/firestore transferState: not transferring the collection ${RECIPES_COLLECTION}: collectionData was called outside an injection context`,
    ]);
  });

  it('says why when a read asks for the transfer and the provider is missing', async () => {
    configure('server', new TransferState(), 'no provider');
    await TestBed.runInInjectionContext(() => firstValueFrom(collectionData(recipesByTitle(serverFirestore), { transferState: true })));
    expect(transferNotes()).toEqual([
      '@angular/fire/firestore transferState: not transferring a query: provideFirestoreTransferState() is not among the application\'s providers',
    ]);
  });

  it('says nothing about a read that did not ask for the transfer', async () => {
    configure('server', new TransferState(), 'no provider');
    await TestBed.runInInjectionContext(() => firstValueFrom(collectionData(recipesByTitle(serverFirestore))));
    await firstValueFrom(collectionData(recipesByTitle(serverFirestore), { transferState: false }));
    expect(transferNotes()).toEqual([]);
  });

  it('transfers a result whose text is not ASCII in the form every supported firebase version rebuilds', async () => {
    const [entry] = savedQueries(await render({}));
    expect(entry.packaged.bundle).toBe(asciiBundle(entry.packaged.bundle));
    expect(entry.packaged.bundle).not.toContain('ñ');
  });
});

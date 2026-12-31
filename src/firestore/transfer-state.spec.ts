/**
 * @fileoverview Browser specs for the Firestore transfer state. The Node specs next to the source
 * cover the logic. These cover what only a browser has: the browser build of the Firebase SDK
 * reading TransferState entries a server wrote, a live listener against the Firestore emulator, and a
 * persistent IndexedDB cache that outlives a page load.
 */

import { TransferState } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { deleteApp, getApp, initializeApp, provideFirebaseApp } from '@angular/fire/app';
import {
  Firestore, Timestamp, collection, collectionData, connectFirestoreEmulator, deleteDoc, disableNetwork, doc, docData, getFirestore,
  initializeFirestore, orderBy, persistentLocalCache, provideFirestore, provideFirestoreTransferState, query, setDoc, updateDoc, where,
} from '@angular/fire/firestore';
import { Observable } from 'rxjs';
import { COMMON_CONFIG, firestoreEmulatorPort } from '../test-config';
import { rando } from '../utils';
import {
  DocumentEntry, PackagedDocument, PackagedQuery, QueryEntry, TRANSFER_FORMAT_VERSION, TRANSFER_STATE_KEY, TransferStore,
  documentEntryId,
} from './transfer-state/entry';
import { asciiBundle, withDatesAsText } from './transfer-state/packaging';
import {
  ACCENTED_DOCUMENT_DATA, ACCENTED_DOCUMENT_PACKAGED, ACCENTED_PATH, EXISTING_DOCUMENT_DATA, EXISTING_DOCUMENT_PACKAGED,
  EXISTING_DOCUMENT_PACKAGED_AGAIN, FIXTURE_PATH, FIXTURE_PROJECT_ID, UPDATED_DOCUMENT_DATA, UPDATED_DOCUMENT_PACKAGED,
} from './transfer-state/testing/fixtures';
import {
  EVENTS, EVENTS_COLLECTION, EVENTS_SINCE_MILLISECONDS, EVENTS_SINCE_PACKAGED, RECIPES_BY_TITLE_DATA, RECIPES_BY_TITLE_PACKAGED,
  RECIPES_BY_TITLE_PACKAGED_AGAIN, RECIPES_COLLECTION, UPDATED_RECIPES_BY_TITLE_DATA, UPDATED_RECIPES_BY_TITLE_PACKAGED,
} from './transfer-state/testing/query-fixtures';

/** Waits long enough for a listener to deliver what the local cache and the emulator hold. */
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 500));

const RECIPE_IDS = ['carnitas', 'jalapeno', 'tamales'];

const recipesByTitle = (firestore: Firestore) => query(collection(firestore, RECIPES_COLLECTION), orderBy('title'));

const eventsSince = (firestore: Firestore) => query(
  collection(firestore, EVENTS_COLLECTION), where('startsAt', '>=', Timestamp.fromMillis(EVENTS_SINCE_MILLISECONDS)), orderBy('startsAt'),
);

/** The TransferState entry a server render would have written for a fixture query. The server writes the query's dates as text and the bundle in ASCII. */
const queryEntry = (packaged: PackagedQuery): QueryEntry => ({
  projectId: FIXTURE_PROJECT_ID,
  databaseId: '(default)',
  createdAt: Date.now(),
  fromCache: false,
  packaged: { ...packaged, bundle: asciiBundle(withDatesAsText(packaged.bundle)) },
});

/** The TransferState entry a server render would have written for one document, keyed by its id as the store keys it. */
const transferStateEntry = (path: string, packaged: PackagedDocument): Record<string, DocumentEntry> => ({
  [documentEntryId(FIXTURE_PROJECT_ID, '(default)', path)]: {
    path, projectId: FIXTURE_PROJECT_ID, databaseId: '(default)', createdAt: Date.now(), packaged,
  },
});

describe('Firestore transfer state in the browser build', () => {
  let firestore: Firestore;
  let backend: Firestore;

  beforeEach(() => {
    // Only the Node build of the SDK can package a document, so the TransferState entries a server would write are built from the fixture.
    const state = new TransferState();
    state.set(TRANSFER_STATE_KEY, {
      version: TRANSFER_FORMAT_VERSION,
      documents: {
        ...transferStateEntry(FIXTURE_PATH, EXISTING_DOCUMENT_PACKAGED),
        ...transferStateEntry(ACCENTED_PATH, { ...ACCENTED_DOCUMENT_PACKAGED, bundle: asciiBundle(ACCENTED_DOCUMENT_PACKAGED.bundle) }),
      },
      queries: [queryEntry(RECIPES_BY_TITLE_PACKAGED), queryEntry(EVENTS_SINCE_PACKAGED)],
    });

    const appName = rando();
    TestBed.configureTestingModule({
      providers: [
        { provide: TransferState, useValue: state },
        provideFirebaseApp(() => initializeApp({ ...COMMON_CONFIG, projectId: FIXTURE_PROJECT_ID }, appName)),
        provideFirestore(() => {
          const instance = getFirestore(getApp(appName));
          connectFirestoreEmulator(instance, 'localhost', firestoreEmulatorPort);
          return instance;
        }),
        provideFirestoreTransferState(),
      ],
    });
    firestore = TestBed.inject(Firestore);

    // The backend's copy is written through a second app, so the instance under test starts with an empty cache, as a page load does.
    backend = TestBed.runInInjectionContext(() => {
      const instance = getFirestore(initializeApp({ ...COMMON_CONFIG, projectId: FIXTURE_PROJECT_ID }, rando()));
      connectFirestoreEmulator(instance, 'localhost', firestoreEmulatorPort);
      return instance;
    });
  });

  // A client left running keeps a connection to the emulator open, and the browser allows only a few per host.
  afterEach(() => TestBed.runInInjectionContext(() => Promise.all([deleteApp(firestore.app), deleteApp(backend.app)])));

  it('paints the TransferState entry synchronously, then follows the live document', async () => {
    await TestBed.runInInjectionContext(() => setDoc(doc(backend, FIXTURE_PATH), EXISTING_DOCUMENT_DATA));
    const emissions: unknown[] = [];
    const subscription = TestBed.runInInjectionContext(() =>
      docData(doc(firestore, FIXTURE_PATH), { transferState: true }).subscribe(value => emissions.push(value)));
    // Read before any await: a value here arrived inside subscribe().
    expect(emissions).toEqual([EXISTING_DOCUMENT_DATA]);

    await settle();
    // The listener's copy from the cache and the backend's copy both hold the painted data, and neither is delivered again.
    expect(emissions).toEqual([EXISTING_DOCUMENT_DATA]);

    await TestBed.runInInjectionContext(() => updateDoc(doc(backend, FIXTURE_PATH), { servings: 6 }));
    await settle();
    expect(emissions).toEqual([EXISTING_DOCUMENT_DATA, { ...EXISTING_DOCUMENT_DATA, servings: 6 }]);
    subscription.unsubscribe();
  });

  it('paints a document whose text is not ASCII', async () => {
    await TestBed.runInInjectionContext(() => setDoc(doc(backend, ACCENTED_PATH), ACCENTED_DOCUMENT_DATA));
    const emissions: unknown[] = [];
    const subscription = TestBed.runInInjectionContext(() =>
      docData(doc(firestore, ACCENTED_PATH), { transferState: true }).subscribe(value => emissions.push(value)));
    expect(emissions).toEqual([ACCENTED_DOCUMENT_DATA]);

    await settle();
    expect(emissions).toEqual([ACCENTED_DOCUMENT_DATA]);
    subscription.unsubscribe();
  });

  it('paints a query\'s TransferState entry synchronously, then follows the live query', async () => {
    await TestBed.runInInjectionContext(() => Promise.all(
      RECIPES_BY_TITLE_DATA.map((data, index) => setDoc(doc(backend, RECIPES_COLLECTION, RECIPE_IDS[index]), data)),
    ));
    const emissions: unknown[] = [];
    const subscription = TestBed.runInInjectionContext(() =>
      collectionData(recipesByTitle(firestore), { transferState: true }).subscribe(value => emissions.push(value)));
    // Read before any await: a value here arrived inside subscribe(). One title is not ASCII.
    expect(emissions).toEqual([RECIPES_BY_TITLE_DATA]);

    await settle();
    // The listener's result from the cache and the backend's result both hold the painted documents, and neither is delivered again.
    expect(emissions).toEqual([RECIPES_BY_TITLE_DATA]);

    await TestBed.runInInjectionContext(() => updateDoc(doc(backend, RECIPES_COLLECTION, 'tamales'), { servings: 10 }));
    await settle();
    expect(emissions).toEqual([RECIPES_BY_TITLE_DATA, [RECIPES_BY_TITLE_DATA[0], RECIPES_BY_TITLE_DATA[1], { title: 'Tamales', servings: 10 }]]);
    subscription.unsubscribe();
  });

  it('follows a live query whose bound is a date', async () => {
    const eventTitles = EVENTS.map(event => event.title);
    await TestBed.runInInjectionContext(() => Promise.all([
      ...EVENTS.map(event => setDoc(doc(backend, EVENTS_COLLECTION, event.id), {
        title: event.title, startsAt: Timestamp.fromMillis(event.startsAtMilliseconds),
      })),
      deleteDoc(doc(backend, EVENTS_COLLECTION, 'party')),
    ]));
    const titles: unknown[][] = [];
    const subscription = TestBed.runInInjectionContext(() =>
      collectionData(eventsSince(firestore), { transferState: true }).subscribe(events => titles.push(events.map(event => event.title))));
    expect(titles).toEqual([eventTitles]);

    await settle();
    const partyStart = Timestamp.fromMillis(EVENTS[1].startsAtMilliseconds + 86_400_000);
    await TestBed.runInInjectionContext(() => setDoc(doc(backend, EVENTS_COLLECTION, 'party'), { title: 'Party', startsAt: partyStart }));
    await settle();
    // The listener sends the backend the query the loaded bundle stored, date included, so the change arrives only when the backend took that query.
    expect(titles).toEqual([eventTitles, [...eventTitles, 'Party']]);
    subscription.unsubscribe();
  });
});

describe('Firestore transfer state with a persistent cache', () => {
  /** One page load: a new Firestore instance over the app's IndexedDB cache, and one TransferState read from the page's store. */
  async function pageLoad(appName: string, store: TransferStore, read: (firestore: Firestore) => Observable<unknown>): Promise<unknown[]> {
    const state = new TransferState();
    state.set(TRANSFER_STATE_KEY, store);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: TransferState, useValue: state },
        provideFirebaseApp(() => initializeApp({ ...COMMON_CONFIG, projectId: FIXTURE_PROJECT_ID }, appName)),
        provideFirestore(() => initializeFirestore(getApp(appName), { localCache: persistentLocalCache() })),
        provideFirestoreTransferState(),
      ],
    });
    const firestore = TestBed.inject(Firestore);

    // Offline, so the cache holds only what TransferState entries put there.
    await TestBed.runInInjectionContext(() => disableNetwork(firestore));

    const emissions: unknown[] = [];
    const subscription = TestBed.runInInjectionContext(() => read(firestore).subscribe(value => emissions.push(value)));
    await settle();
    subscription.unsubscribe();

    // Closes this instance. Its IndexedDB database stays for the next page load.
    await TestBed.runInInjectionContext(() => deleteApp(getApp(appName)));

    return emissions;
  }

  /** A page load whose store holds the fixture document, read with docData. */
  const documentPageLoad = (appName: string, packaged: PackagedDocument) => pageLoad(
    appName,
    { version: TRANSFER_FORMAT_VERSION, documents: transferStateEntry(FIXTURE_PATH, packaged), queries: [] },
    firestore => docData(doc(firestore, FIXTURE_PATH), { transferState: true }),
  );

  /** A page load whose store holds the fixture query's result, read with collectionData. */
  const queryPageLoad = (appName: string, packaged: PackagedQuery) => pageLoad(
    appName,
    { version: TRANSFER_FORMAT_VERSION, documents: {}, queries: [queryEntry(packaged)] },
    firestore => collectionData(recipesByTitle(firestore), { transferState: true }),
  );

  /** How many packaged documents the persistent cache has a record of loading. */
  function loadedCount(appName: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const opening = indexedDB.open(`firestore/${appName}/${FIXTURE_PROJECT_ID}/main`);
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const database = opening.result;
        const counting = database.transaction('bundles').objectStore('bundles').count();
        counting.onerror = () => reject(counting.error);
        counting.onsuccess = () => {
          database.close();
          resolve(counting.result);
        };
      };
    });
  }

  it('loads a packaged document once when a later page carries the same version', async () => {
    const appName = rando();
    expect(await documentPageLoad(appName, EXISTING_DOCUMENT_PACKAGED)).toEqual([EXISTING_DOCUMENT_DATA]);
    expect(await loadedCount(appName)).toBe(1);

    expect(await documentPageLoad(appName, EXISTING_DOCUMENT_PACKAGED_AGAIN)).toEqual([EXISTING_DOCUMENT_DATA]);
    expect(await loadedCount(appName)).toBe(1);
  });

  it('loads the packaged document when a later page carries a newer version', async () => {
    const appName = rando();
    await documentPageLoad(appName, EXISTING_DOCUMENT_PACKAGED);

    // An unloaded newer version would let the listener deliver the older cached copy after it.
    expect(await documentPageLoad(appName, UPDATED_DOCUMENT_PACKAGED)).toEqual([UPDATED_DOCUMENT_DATA]);
    expect(await loadedCount(appName)).toBe(2);
  });

  it('loads a packaged query result once when a later page carries the same documents', async () => {
    const appName = rando();
    expect(await queryPageLoad(appName, RECIPES_BY_TITLE_PACKAGED)).toEqual([RECIPES_BY_TITLE_DATA]);
    expect(await loadedCount(appName)).toBe(1);

    expect(await queryPageLoad(appName, RECIPES_BY_TITLE_PACKAGED_AGAIN)).toEqual([RECIPES_BY_TITLE_DATA]);
    expect(await loadedCount(appName)).toBe(1);
  });

  it('loads the packaged query result when a later page carries changed documents', async () => {
    const appName = rando();
    await queryPageLoad(appName, RECIPES_BY_TITLE_PACKAGED);

    // An unloaded newer result would let the listener deliver the older cached documents after it.
    expect(await queryPageLoad(appName, UPDATED_RECIPES_BY_TITLE_PACKAGED)).toEqual([UPDATED_RECIPES_BY_TITLE_DATA]);
    expect(await loadedCount(appName)).toBe(2);
  });
});

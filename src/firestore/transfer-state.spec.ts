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
  Firestore, connectFirestoreEmulator, disableNetwork, doc, docData, getFirestore, initializeFirestore, persistentLocalCache,
  provideFirestore, provideFirestoreTransferState, setDoc, updateDoc,
} from '@angular/fire/firestore';
import { COMMON_CONFIG, firestoreEmulatorPort } from '../test-config';
import { rando } from '../utils';
import { DocumentEntry, PackagedDocument, TRANSFER_FORMAT_VERSION, TRANSFER_STATE_KEY, documentEntryId } from './transfer-state/entry';
import { asciiBundle } from './transfer-state/packaging';
import {
  ACCENTED_DOCUMENT_DATA, ACCENTED_DOCUMENT_PACKAGED, ACCENTED_PATH, EXISTING_DOCUMENT_DATA, EXISTING_DOCUMENT_PACKAGED,
  EXISTING_DOCUMENT_PACKAGED_AGAIN, FIXTURE_PATH, FIXTURE_PROJECT_ID, UPDATED_DOCUMENT_DATA, UPDATED_DOCUMENT_PACKAGED,
} from './transfer-state/testing/fixtures';

/** Waits long enough for a listener to deliver what the local cache and the emulator hold. */
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 500));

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
});

describe('Firestore transfer state with a persistent cache', () => {
  /** One page load: a new Firestore instance over the app's IndexedDB cache, and one TransferState read of the fixture document. */
  async function pageLoad(appName: string, packaged: PackagedDocument): Promise<unknown[]> {
    const state = new TransferState();
    state.set(TRANSFER_STATE_KEY, { version: TRANSFER_FORMAT_VERSION, documents: transferStateEntry(FIXTURE_PATH, packaged) });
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
    const subscription = TestBed.runInInjectionContext(() =>
      docData(doc(firestore, FIXTURE_PATH), { transferState: true }).subscribe(value => emissions.push(value)));
    await settle();
    subscription.unsubscribe();

    // Closes this instance. Its IndexedDB database stays for the next page load.
    await TestBed.runInInjectionContext(() => deleteApp(getApp(appName)));

    return emissions;
  }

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
    expect(await pageLoad(appName, EXISTING_DOCUMENT_PACKAGED)).toEqual([EXISTING_DOCUMENT_DATA]);
    expect(await loadedCount(appName)).toBe(1);

    expect(await pageLoad(appName, EXISTING_DOCUMENT_PACKAGED_AGAIN)).toEqual([EXISTING_DOCUMENT_DATA]);
    expect(await loadedCount(appName)).toBe(1);
  });

  it('loads the packaged document when a later page carries a newer version', async () => {
    const appName = rando();
    await pageLoad(appName, EXISTING_DOCUMENT_PACKAGED);

    // An unloaded newer version would let the listener deliver the older cached copy after it.
    expect(await pageLoad(appName, UPDATED_DOCUMENT_PACKAGED)).toEqual([UPDATED_DOCUMENT_DATA]);
    expect(await loadedCount(appName)).toBe(2);
  });
});

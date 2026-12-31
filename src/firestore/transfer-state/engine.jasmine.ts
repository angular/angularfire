/**
 * @fileoverview Node specs for the TransferState engine on its own, without `docData`: what the
 * server saves into `TransferState` and when it stops, and what the browser serves from it and
 * when it stops. A spec decides when the application is stable by holding and releasing a pending
 * task.
 */

import { ApplicationRef, PLATFORM_ID, PendingTasks, TransferState, makeStateKey } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  DocumentSnapshot, Firestore, disableNetwork, doc, getDocFromCache, initializeFirestore, memoryLocalCache, onSnapshot,
  terminate,
} from 'firebase/firestore';
import { Subject, of } from 'rxjs';
import { rando } from '../../utils';
import { ɵFirestoreTransferStateEngine } from './engine';
import { TRANSFER_FORMAT_VERSION, TRANSFER_STATE_KEY, TransferStore, documentEntryId } from './entry';
import { rebuildDocument } from './packaging';
import {
  EXISTING_DOCUMENT_DATA, EXISTING_DOCUMENT_PACKAGED, FIXTURE_PATH, FIXTURE_PROJECT_ID, UPDATED_DOCUMENT_DATA,
  UPDATED_DOCUMENT_PACKAGED,
} from './testing/fixtures';
import { FIRESTORE_TRANSFER_STATE, FIRESTORE_TRANSFER_STATE_OPTIONS, FirestoreTransferStateOptions } from './token';

const ABSENT_PATH = 'transfer-state/absent';

const savedStore = (state: TransferState): TransferStore | undefined => JSON.parse(state.toJson())['@angular/fire/firestore'];

/** One server read that delivers the given snapshots at once, the way a read does before the application is stable. */
const save = (engine: ɵFirestoreTransferStateEngine, ...snapshots: DocumentSnapshot[]) =>
  engine.saveUntilStable(of(...snapshots)).subscribe();

/** Rebuilds a TransferState from serialized JSON the way the browser platform does. */
function transferStateFromJson(json: string): TransferState {
  const transferState = new TransferState();
  const store: Record<string, unknown> = JSON.parse(json);
  for (const rawKey of Object.keys(store)) {
    transferState.set(makeStateKey<unknown>(rawKey), store[rawKey]);
  }
  return transferState;
}

function configure(platform: 'server' | 'browser', transferState: TransferState, options: FirestoreTransferStateOptions = {}) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: PLATFORM_ID, useValue: platform },
      { provide: TransferState, useValue: transferState },
      { provide: FIRESTORE_TRANSFER_STATE_OPTIONS, useValue: options },
      ɵFirestoreTransferStateEngine,
      { provide: FIRESTORE_TRANSFER_STATE, useExisting: ɵFirestoreTransferStateEngine },
    ],
  });
  return TestBed.inject(ɵFirestoreTransferStateEngine);
}

function absentSnapshot(firestore: Firestore): Promise<DocumentSnapshot> {
  return new Promise((resolve, reject) => {
    const stop = onSnapshot(doc(firestore, ABSENT_PATH), snapshot => { stop(); resolve(snapshot); }, reject);
  });
}

describe('ɵFirestoreTransferStateEngine', () => {
  const app = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `engine-${rando()}`);
  let firestore: Firestore;
  let existing: DocumentSnapshot;
  let warn: jasmine.Spy;
  const entryId = documentEntryId(FIXTURE_PROJECT_ID, '(default)', FIXTURE_PATH);
  const absentEntryId = documentEntryId(FIXTURE_PROJECT_ID, '(default)', ABSENT_PATH);

  /** The data the fixture document's TransferState entry would give the browser, or undefined when the page carries no entry for it. */
  const savedData = (state: TransferState): unknown => {
    const packaged = savedStore(state)?.documents[entryId]?.packaged;
    return packaged ? rebuildDocument(doc(firestore, FIXTURE_PATH), packaged).data() : undefined;
  };

  beforeEach(async () => {
    firestore = initializeFirestore(app, { localCache: memoryLocalCache() });
    await disableNetwork(firestore);
    existing = rebuildDocument(doc(firestore, FIXTURE_PATH), EXISTING_DOCUMENT_PACKAGED);
    warn = spyOn(console, 'warn');
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    return terminate(firestore);
  });
  afterAll(() => deleteApp(app));

  describe('on the server', () => {
    it('saves each snapshot as it is delivered, so the TransferState entry holds the newest one', () => {
      const state = new TransferState();
      const engine = configure('server', state);
      expect(engine.isServer).toBe(true);
      // A zone-wrapped read holds the application unstable until its first value. This stands in for that.
      const release = TestBed.inject(PendingTasks).add();

      const live = new Subject<DocumentSnapshot>();
      const delivered: DocumentSnapshot[] = [];
      engine.saveUntilStable(live).subscribe(snapshot => delivered.push(snapshot));

      live.next(existing);
      expect(state.hasKey(TRANSFER_STATE_KEY)).toBe(true);
      expect(savedData(state)).toEqual(EXISTING_DOCUMENT_DATA);

      const updated = rebuildDocument(doc(firestore, FIXTURE_PATH), UPDATED_DOCUMENT_PACKAGED);
      live.next(updated);
      const store = savedStore(state);
      expect(store?.version).toBe(TRANSFER_FORMAT_VERSION);
      expect(Object.keys(store?.documents ?? {})).toEqual([entryId]);
      expect(savedData(state)).toEqual(UPDATED_DOCUMENT_DATA);
      expect(typeof store?.documents[entryId].createdAt).toBe('number');
      expect(delivered).toEqual([existing, updated]);
      expect(warn).not.toHaveBeenCalled();
      release();
    });

    it('stops saving and delivering once the application has reported stable', async () => {
      const state = new TransferState();
      const engine = configure('server', state);
      const release = TestBed.inject(PendingTasks).add();
      const live = new Subject<DocumentSnapshot>();
      const delivered: DocumentSnapshot[] = [];
      engine.saveUntilStable(live).subscribe(snapshot => delivered.push(snapshot));
      live.next(existing);
      release();
      await TestBed.inject(ApplicationRef).whenStable();

      live.next(rebuildDocument(doc(firestore, FIXTURE_PATH), UPDATED_DOCUMENT_PACKAGED));
      expect(delivered).toEqual([existing]);
      expect(savedData(state)).toEqual(EXISTING_DOCUMENT_DATA);
    });

    it('removes a saved entry when a later snapshot cannot be packaged', () => {
      const state = new TransferState();
      const engine = configure('server', state);
      const release = TestBed.inject(PendingTasks).add();
      const live = new Subject<DocumentSnapshot>();
      const delivered: DocumentSnapshot[] = [];
      engine.saveUntilStable(live).subscribe(snapshot => delivered.push(snapshot));
      live.next(existing);
      expect(savedData(state)).toEqual(EXISTING_DOCUMENT_DATA);

      const unpackageable = rebuildDocument(doc(firestore, FIXTURE_PATH), EXISTING_DOCUMENT_PACKAGED);
      spyOn(unpackageable, 'toJSON').and.throwError('DocumentSnapshot.toJSON() attempted to serialize a document with pending writes.');
      live.next(unpackageable);
      expect(delivered).toEqual([existing, unpackageable]);
      expect(savedStore(state)?.documents).toEqual({});
      expect(warn.calls.mostRecent().args[0]).toContain('pending writes');
      release();
    });

    it('removes a saved entry when the read then fails, while the application is not yet stable', () => {
      const state = new TransferState();
      const engine = configure('server', state);
      const release = TestBed.inject(PendingTasks).add();
      const live = new Subject<DocumentSnapshot>();
      const errors: unknown[] = [];
      engine.saveUntilStable(live).subscribe({ error: error => errors.push(error) });
      live.next(existing);
      expect(savedData(state)).toEqual(EXISTING_DOCUMENT_DATA);

      live.error(new Error('permission-denied'));
      expect(errors.length).toBe(1);
      expect(savedStore(state)?.documents).toEqual({});
      release();
    });

    it('keeps a saved entry when the read fails after the application reported stable', async () => {
      const state = new TransferState();
      const engine = configure('server', state);
      const release = TestBed.inject(PendingTasks).add();
      const live = new Subject<DocumentSnapshot>();
      engine.saveUntilStable(live).subscribe({ error: () => undefined });
      live.next(existing);
      release();
      await TestBed.inject(ApplicationRef).whenStable();

      live.error(new Error('permission-denied'));
      expect(savedData(state)).toEqual(EXISTING_DOCUMENT_DATA);
    });

    it('writes the null marker for an absent document', async () => {
      const state = new TransferState();
      save(configure('server', state), await absentSnapshot(firestore));
      expect(savedStore(state)?.documents[absentEntryId].packaged).toBeNull();
    });

    it('refuses a placeholder from the browser build and says why', () => {
      const state = new TransferState();
      const engine = configure('server', state);
      spyOn(existing, 'toJSON').and.returnValue({ ...EXISTING_DOCUMENT_PACKAGED, bundle: 'NOT SUPPORTED' });
      save(engine, existing);
      expect(state.isEmpty).toBe(true);
      expect(warn.calls.mostRecent().args[0]).toContain('Node build');
    });

    it('keeps two renders apart even when they share one Firestore instance', async () => {
      const firstRender = new TransferState();
      save(configure('server', firstRender), existing);
      const secondRender = new TransferState();
      save(configure('server', secondRender), await absentSnapshot(firestore));
      expect(Object.keys(savedStore(firstRender)?.documents ?? {})).toEqual([entryId]);
      expect(Object.keys(savedStore(secondRender)?.documents ?? {})).toEqual([absentEntryId]);
    });

    it('ignores reads', () => {
      const engine = configure('server', new TransferState());
      expect(engine.readDocument(doc(firestore, FIXTURE_PATH))).toBeUndefined();
    });

    it('leaves the page without an entry when nothing was saved', () => {
      const state = new TransferState();
      configure('server', state);
      expect(state.isEmpty).toBe(true);
    });
  });

  describe('in the browser', () => {
    let serverJson: string;

    beforeEach(() => {
      const state = new TransferState();
      save(configure('server', state), existing);
      serverJson = state.toJson();
    });

    it('serves the entry to every read while the window is open, and loads it into the cache once', async () => {
      const state = transferStateFromJson(serverJson);
      const engine = configure('browser', state);
      expect(engine.isServer).toBe(false);
      expect(state.hasKey(TRANSFER_STATE_KEY)).toBe(false);
      // A page that is still loading has work pending, which keeps the window open across the await below.
      const release = TestBed.inject(PendingTasks).add();

      engine.applicationBootstrapped();
      const reference = doc(firestore, FIXTURE_PATH);
      const first = engine.readDocument(reference);
      expect(first?.snapshot?.data()).toEqual(EXISTING_DOCUMENT_DATA);
      await first?.cached;
      expect((await getDocFromCache(reference)).data()).toEqual(EXISTING_DOCUMENT_DATA);

      const second = engine.readDocument(reference);
      expect(second?.snapshot?.data()).toEqual(EXISTING_DOCUMENT_DATA);
      expect(second?.cached).toBe(first?.cached);

      expect(engine.readDocument(doc(firestore, 'transfer-state/other'))).toBeUndefined();
      expect(warn.calls.mostRecent().args[0]).toContain('no TransferState entry');

      release();
      await TestBed.inject(ApplicationRef).whenStable();
      expect(engine.readDocument(reference)).toBeUndefined();
      expect(warn.calls.allArgs().some(([message]) => String(message).includes('never consumed'))).toBe(false);
    });

    it('tells a live snapshot of the transferred version from a newer one', () => {
      const reference = doc(firestore, FIXTURE_PATH);
      const served = configure('browser', transferStateFromJson(serverJson)).readDocument(reference);
      expect(served?.repeats(rebuildDocument(reference, EXISTING_DOCUMENT_PACKAGED))).toBe(true);
      expect(served?.repeats(rebuildDocument(reference, UPDATED_DOCUMENT_PACKAGED))).toBe(false);
    });

    it('serves the null marker as an absent snapshot', async () => {
      const state = new TransferState();
      const absent = await absentSnapshot(firestore);
      save(configure('server', state), absent);
      const engine = configure('browser', transferStateFromJson(state.toJson()));
      const served = engine.readDocument(doc(firestore, ABSENT_PATH));
      expect(served).toBeDefined();
      expect(served?.snapshot).toBeUndefined();
      expect(served?.repeats(absent)).toBe(true);
      expect(served?.repeats(existing)).toBe(false);
      await expectAsync(served?.cached ?? Promise.reject(new Error('no promise'))).toBeResolved();
    });

    it('serves an entry however old it is when the app sets no maxAge', () => {
      const state = transferStateFromJson(serverJson);
      const store = state.get(TRANSFER_STATE_KEY, null);
      if (store === null) { fail('no store'); return; }
      store.documents[entryId].createdAt = Date.now() - 30 * 24 * 3_600_000;
      expect(configure('browser', state).readDocument(doc(firestore, FIXTURE_PATH))).toBeDefined();
    });

    it('ignores an entry older than the maxAge the app sets', () => {
      const state = transferStateFromJson(serverJson);
      const store = state.get(TRANSFER_STATE_KEY, null);
      if (store === null) { fail('no store'); return; }
      store.documents[entryId].createdAt = Date.now() - 2 * 3_600_000;
      expect(configure('browser', state, { maxAge: 3_600_000 }).readDocument(doc(firestore, FIXTURE_PATH))).toBeUndefined();
      expect(warn.calls.mostRecent().args[0]).toContain('maxAge');
    });

    it('serves an entry younger than the maxAge the app sets', () => {
      const state = transferStateFromJson(serverJson);
      const store = state.get(TRANSFER_STATE_KEY, null);
      if (store === null) { fail('no store'); return; }
      store.documents[entryId].createdAt = Date.now() - 2 * 3_600_000;
      expect(configure('browser', state, { maxAge: 3 * 3_600_000 }).readDocument(doc(firestore, FIXTURE_PATH))).toBeDefined();
    });

    it('ignores a store written in another format version', () => {
      const state = transferStateFromJson(serverJson);
      const store = state.get(TRANSFER_STATE_KEY, null);
      if (store === null) { fail('no store'); return; }
      store.version = TRANSFER_FORMAT_VERSION + 1;
      expect(configure('browser', state).readDocument(doc(firestore, FIXTURE_PATH))).toBeUndefined();
      expect(warn.calls.mostRecent().args[0]).toContain('format');
    });

    it('does not match a different database', async () => {
      const other = initializeFirestore(app, { localCache: memoryLocalCache() }, 'second');
      const engine = configure('browser', transferStateFromJson(serverJson));
      expect(engine.readDocument(doc(other, FIXTURE_PATH))).toBeUndefined();
      await terminate(other);
    });

    it('closes the window when the application first stabilizes and reports what nobody consumed', async () => {
      const engine = configure('browser', transferStateFromJson(serverJson));
      engine.applicationBootstrapped();

      await TestBed.inject(ApplicationRef).whenStable();
      expect(engine.readDocument(doc(firestore, FIXTURE_PATH))).toBeUndefined();
      expect(warn.calls.allArgs().some(([message]) => String(message).includes('never consumed') && String(message).includes(FIXTURE_PATH))).toBe(true);
    });

    it('keeps serving entries when a read is made before the application has bootstrapped', async () => {
      const engine = configure('browser', transferStateFromJson(serverJson));
      const reference = doc(firestore, FIXTURE_PATH);
      expect(engine.readDocument(reference)).toBeDefined();

      // Before bootstrap nothing is pending yet, so the application already reports stable.
      await TestBed.inject(ApplicationRef).whenStable();
      expect(engine.readDocument(reference)).toBeDefined();

      engine.applicationBootstrapped();
      await TestBed.inject(ApplicationRef).whenStable();
      expect(engine.readDocument(reference)).toBeUndefined();
    });

    it('reports transfersByDefault from the provider options', () => {
      expect(configure('browser', new TransferState()).transfersByDefault).toBe(false);
      expect(configure('browser', new TransferState(), { transferState: true }).transfersByDefault).toBe(true);
    });
  });
});

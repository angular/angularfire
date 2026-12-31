/**
 * @fileoverview Node specs for `docData` with the transfer state, from the server's read to the
 * browser's. A spec plays both sides: a read through one Firestore instance writes the page's JSON
 * as a server render would, and a read through a second instance of the same project starts from
 * that JSON as a browser would. Both instances are offline, so every value comes from a fixture or
 * from a write the spec makes.
 */

import { APP_BOOTSTRAP_LISTENER, ApplicationRef, PLATFORM_ID, PendingTasks, TransferState, makeStateKey } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  DocumentReference, Firestore, FirestoreDataConverter, disableNetwork, doc, getDocFromCache, initializeFirestore,
  loadBundle, memoryLocalCache, setDoc, terminate,
} from 'firebase/firestore';
import { Observable, Subscription, firstValueFrom } from 'rxjs';
import { rando } from '../../utils';
import { docData } from './doc-data';
import { TRANSFER_FORMAT_VERSION, TRANSFER_STATE_KEY, TransferStore, documentEntryId } from './entry';
import { loadPackagedDocument, rebuildDocument } from './packaging';
import { provideFirestoreTransferState } from './provider';
import {
  ACCENTED_DOCUMENT_DATA, ACCENTED_DOCUMENT_PACKAGED, ACCENTED_PATH, EXISTING_DOCUMENT_DATA, EXISTING_DOCUMENT_PACKAGED,
  FIXTURE_PATH, FIXTURE_PROJECT_ID, UPDATED_DOCUMENT_DATA, UPDATED_DOCUMENT_PACKAGED,
} from './testing/fixtures';
import { FirestoreTransferStateOptions } from './token';

const ABSENT_PATH = 'transfer-state/absent';

class Recipe {
  constructor(readonly title: string, readonly servings: number) {}
}

const recipeConverter: FirestoreDataConverter<Recipe> = {
  toFirestore: recipe => ({ title: recipe.title, servings: recipe.servings }),
  fromFirestore: snapshot => new Recipe(snapshot.data().title, snapshot.data().servings),
};

/** JSON.stringify writes every Map as {}, so two of these with different fields look alike to it. */
const fieldMapConverter: FirestoreDataConverter<Map<string, unknown>> = {
  toFirestore: fields => Object.fromEntries(fields),
  fromFirestore: snapshot => new Map(Object.entries(snapshot.data())),
};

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

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 100));

describe('docData with transfer state', () => {
  // Two apps on one project and the default database, as a server and a browser are.
  const serverApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `doc-data-server-${rando()}`);
  const browserApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `doc-data-browser-${rando()}`);

  let serverFirestore: Firestore;
  let browserFirestore: Firestore;
  let warn: jasmine.Spy;
  let opened: Subscription;

  beforeEach(async () => {
    serverFirestore = initializeFirestore(serverApp, { localCache: memoryLocalCache() });
    await disableNetwork(serverFirestore);
    await loadPackagedDocument(serverFirestore, EXISTING_DOCUMENT_PACKAGED);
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

  /** Subscribes inside the TestBed's injection context and returns the array the read's values and errors land in. */
  function collect<V>(read: () => Observable<V>): { values: V[]; errors: unknown[] } {
    const collected: { values: V[]; errors: unknown[] } = { values: [], errors: [] };
    opened.add(TestBed.runInInjectionContext(() => read().subscribe({
      next: value => collected.values.push(value),
      error: error => collected.errors.push(error),
    })));
    return collected;
  }

  /** Runs one server read up to its first value and returns the page JSON. */
  async function render(
    options: FirestoreTransferStateOptions | 'no provider',
    readOptions: { transferState?: boolean } = { transferState: true },
    path = FIXTURE_PATH,
  ): Promise<string> {
    const state = new TransferState();
    configure('server', state, options);
    const value = await TestBed.runInInjectionContext(() => firstValueFrom(docData(doc(serverFirestore, path), readOptions)));
    expect(value).toEqual(path === FIXTURE_PATH ? EXISTING_DOCUMENT_DATA : undefined);
    return state.toJson();
  }

  /** The data the TransferState entry would give the browser, or undefined when the page carries no entry for the document. */
  function savedData(state: TransferState): unknown {
    const store: TransferStore | undefined = JSON.parse(state.toJson())['@angular/fire/firestore'];
    const packaged = Object.values(store?.documents ?? {})[0]?.packaged;
    return packaged ? rebuildDocument(doc(browserFirestore, FIXTURE_PATH), packaged).data() : undefined;
  }

  it('server writes the entry, browser paints it synchronously, then the live listener attaches once', async () => {
    const json = await render({});
    expect(json).toContain('transfer-state');

    configure('browser', transferStateFromJson(json), {});
    const { values } = collect(() => docData(doc(browserFirestore, FIXTURE_PATH), { transferState: true }));
    // Read before any await: a value here arrived inside subscribe().
    expect(values).toEqual([EXISTING_DOCUMENT_DATA]);

    await settle();
    // The live listener's first value equals the painted one and is suppressed.
    expect(values).toEqual([EXISTING_DOCUMENT_DATA]);
    expect((await getDocFromCache(doc(browserFirestore, FIXTURE_PATH))).data()).toEqual(EXISTING_DOCUMENT_DATA);
  });

  it('gives every read of the document its value inside subscribe()', async () => {
    configure('browser', transferStateFromJson(await render({})), {});
    const first = collect(() => docData(doc(browserFirestore, FIXTURE_PATH), { transferState: true }));
    const second = collect(() => docData(doc(browserFirestore, FIXTURE_PATH).withConverter(recipeConverter), { transferState: true }));
    expect(first.values).toEqual([EXISTING_DOCUMENT_DATA]);
    expect(second.values).toEqual([new Recipe('Carnitas', 4)]);

    await settle();
    expect(first.values.length).toBe(1);
    expect(second.values.length).toBe(1);
  });

  it('delivers a converter\'s error through the observable, as a read without transfer does', async () => {
    const failing: FirestoreDataConverter<Recipe> = {
      toFirestore: recipe => ({ title: recipe.title }),
      fromFirestore: () => { throw new Error('not a recipe'); },
    };
    configure('browser', transferStateFromJson(await render({})), {});
    const { values, errors } = collect(() => docData(doc(browserFirestore, FIXTURE_PATH).withConverter(failing), { transferState: true }));
    expect(values).toEqual([]);
    expect(errors.map(String)).toEqual(['Error: not a recipe']);
  });

  it('starts a later subscription from the current document, not from the TransferState entry', async () => {
    configure('browser', transferStateFromJson(await render({})), {});
    const read = TestBed.runInInjectionContext(() => docData(doc(browserFirestore, FIXTURE_PATH), { transferState: true }));
    const first: unknown[] = [];
    opened.add(read.subscribe(value => first.push(value)));
    expect(first).toEqual([EXISTING_DOCUMENT_DATA]);

    // Angular calls these once the root component is bootstrapped. TransferState entries stop being served at the next stable report.
    for (const listener of TestBed.inject(APP_BOOTSTRAP_LISTENER, [])) {
      Reflect.apply(listener, undefined, []);
    }

    await settle();
    await TestBed.inject(ApplicationRef).whenStable();
    await loadPackagedDocument(browserFirestore, UPDATED_DOCUMENT_PACKAGED);
    await settle();
    expect(first).toEqual([EXISTING_DOCUMENT_DATA, UPDATED_DOCUMENT_DATA]);

    const second: unknown[] = [];
    opened.add(read.subscribe(value => second.push(value)));
    expect(second).toEqual([]);
    await settle();
    expect(second).toEqual([UPDATED_DOCUMENT_DATA]);
  });

  it('does not load the packaged document for a read nobody subscribes to', async () => {
    configure('browser', transferStateFromJson(await render({})), {});
    TestBed.runInInjectionContext(() => docData(doc(browserFirestore, FIXTURE_PATH), { transferState: true }));
    await settle();
    await expectAsync(getDocFromCache(doc(browserFirestore, FIXTURE_PATH))).toBeRejected();
  });

  it('keeps an old cached copy hidden when the server found the document absent', async () => {
    // A copy left by an earlier visit, in a cache that outlives the page.
    await loadPackagedDocument(browserFirestore, EXISTING_DOCUMENT_PACKAGED);
    const state = new TransferState();
    state.set(TRANSFER_STATE_KEY, {
      version: TRANSFER_FORMAT_VERSION,
      documents: {
        [documentEntryId(FIXTURE_PROJECT_ID, '(default)', FIXTURE_PATH)]: {
          path: FIXTURE_PATH, projectId: FIXTURE_PROJECT_ID, databaseId: '(default)', createdAt: Date.now(), packaged: null,
        },
      },
      queries: [],
    });
    configure('browser', state, {});
    const { values } = collect(() => docData(doc(browserFirestore, FIXTURE_PATH), { transferState: true }));
    await settle();
    expect(values).toEqual([undefined]);
  });

  it('loads the packaged document into each Firestore instance that reads it', async () => {
    const secondApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `doc-data-second-${rando()}`);
    const secondFirestore = initializeFirestore(secondApp, { localCache: memoryLocalCache() });
    await disableNetwork(secondFirestore);
    configure('browser', transferStateFromJson(await render({})), {});
    const first = collect(() => docData(doc(browserFirestore, FIXTURE_PATH), { transferState: true }));
    const second = collect(() => docData(doc(secondFirestore, FIXTURE_PATH), { transferState: true }));
    await settle();
    expect(first.values).toEqual([EXISTING_DOCUMENT_DATA]);
    expect(second.values).toEqual([EXISTING_DOCUMENT_DATA]);
    expect((await getDocFromCache(doc(secondFirestore, FIXTURE_PATH))).data()).toEqual(EXISTING_DOCUMENT_DATA);
    opened.unsubscribe();
    opened = new Subscription();
    await deleteApp(secondApp);
  });

  it('transfers a document whose text is not ASCII', async () => {
    await loadBundle(serverFirestore, ACCENTED_DOCUMENT_PACKAGED.bundle);
    const state = new TransferState();
    configure('server', state, {});
    await TestBed.runInInjectionContext(() => firstValueFrom(docData(doc(serverFirestore, ACCENTED_PATH), { transferState: true })));
    configure('browser', transferStateFromJson(state.toJson()), {});
    const { values } = collect(() => docData(doc(browserFirestore, ACCENTED_PATH), { transferState: true }));
    expect(values).toEqual([ACCENTED_DOCUMENT_DATA]);
    await settle();
    expect(values).toEqual([ACCENTED_DOCUMENT_DATA]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('lets a newer live value through after the paint', async () => {
    const json = await render({});
    // A previous session left a newer copy in the browser's cache.
    await loadPackagedDocument(browserFirestore, UPDATED_DOCUMENT_PACKAGED);

    configure('browser', transferStateFromJson(json), {});
    const { values } = collect(() => docData(doc(browserFirestore, FIXTURE_PATH), { transferState: true }));
    expect(values).toEqual([EXISTING_DOCUMENT_DATA]);
    await settle();
    expect(values).toEqual([EXISTING_DOCUMENT_DATA, UPDATED_DOCUMENT_DATA]);
  });

  it('transfers an absent document as undefined', async () => {
    const json = await render({}, { transferState: true }, ABSENT_PATH);
    configure('browser', transferStateFromJson(json), {});
    const { values } = collect(() => docData(doc(browserFirestore, ABSENT_PATH), { transferState: true }));
    expect(values).toEqual([undefined]);
    await settle();
    expect(values).toEqual([undefined]);
  });

  it('applies idField and the converter to the painted value', async () => {
    configure('browser', transferStateFromJson(await render({})), {});
    const withId = collect(() => docData(doc(browserFirestore, FIXTURE_PATH), { transferState: true, idField: 'id' }));
    expect(withId.values).toEqual([{ ...EXISTING_DOCUMENT_DATA, id: 'existing' }]);
    opened.unsubscribe();
    opened = new Subscription();

    configure('browser', transferStateFromJson(await render({})), {});
    const converted = collect(() => docData(doc(browserFirestore, FIXTURE_PATH).withConverter(recipeConverter), { transferState: true }));
    expect(converted.values).toEqual([new Recipe('Carnitas', 4)]);
    expect(converted.values[0] instanceof Recipe).toBe(true);
    await settle();
    // The live listener's first snapshot, read through the same converter, repeats the painted one and is dropped.
    expect(converted.values.length).toBe(1);
  });

  it('delivers a newer version even when the converter\'s values look alike as JSON', async () => {
    const json = await render({});
    await loadPackagedDocument(browserFirestore, UPDATED_DOCUMENT_PACKAGED);

    configure('browser', transferStateFromJson(json), {});
    const { values, errors } = collect(() => docData(doc(browserFirestore, FIXTURE_PATH).withConverter(fieldMapConverter), { transferState: true }));
    await settle();
    expect(errors).toEqual([]);
    expect(values.map(fields => fields?.get('servings'))).toEqual([4, 6]);
  });

  it('does nothing without the provider', async () => {
    const state = new TransferState();
    configure('server', state, 'no provider');
    await TestBed.runInInjectionContext(() => firstValueFrom(docData(doc(serverFirestore, FIXTURE_PATH), { transferState: true })));
    expect(state.isEmpty).toBe(true);

    // The page carries an entry, and without the provider nothing may read it.
    configure('browser', transferStateFromJson(await render({})), 'no provider');
    const { values } = collect(() => docData(doc(browserFirestore, FIXTURE_PATH), { transferState: true }));
    expect(values).toEqual([]);
  });

  it('does nothing when the read does not opt in', async () => {
    const state = new TransferState();
    configure('server', state, {});
    await TestBed.runInInjectionContext(() => firstValueFrom(docData(doc(serverFirestore, FIXTURE_PATH))));
    expect(state.isEmpty).toBe(true);
  });

  it('automatic mode transfers unless the read opts out', async () => {
    expect(await render({ transferState: true }, {})).toContain('transfer-state');
    const state = new TransferState();
    configure('server', state, { transferState: true });
    await TestBed.runInInjectionContext(() => firstValueFrom(docData(doc(serverFirestore, FIXTURE_PATH), { transferState: false })));
    expect(state.isEmpty).toBe(true);
  });

  it('saves the entry as the value is delivered', async () => {
    const state = new TransferState();
    configure('server', state, {});
    const savedAtDelivery: boolean[] = [];
    opened.add(TestBed.runInInjectionContext(() => docData(doc(serverFirestore, FIXTURE_PATH), { transferState: true })
      .subscribe(() => savedAtDelivery.push(state.hasKey(TRANSFER_STATE_KEY)))));
    await settle();
    expect(savedAtDelivery).toEqual([true]);
  });

  it('delivers and saves a later value while the application is not yet stable', async () => {
    const state = new TransferState();
    configure('server', state, {});
    // Something slower than the read (another read, an HTTP call) keeps the render open.
    const release = TestBed.inject(PendingTasks).add();

    const { values } = collect(() => docData(doc(serverFirestore, FIXTURE_PATH), { transferState: true }));
    await settle();
    // A newer copy loaded into the cache makes the attached listener emit it, with no pending writes.
    await loadPackagedDocument(serverFirestore, UPDATED_DOCUMENT_PACKAGED);

    await settle();
    expect(values).toEqual([EXISTING_DOCUMENT_DATA, UPDATED_DOCUMENT_DATA]);
    expect(savedData(state)).toEqual(UPDATED_DOCUMENT_DATA);
    release();
  });

  it('neither delivers nor saves a value that arrives after the application reported stable', async () => {
    const state = new TransferState();
    configure('server', state, {});
    const { values } = collect(() => docData(doc(serverFirestore, FIXTURE_PATH), { transferState: true }));
    await settle();
    await TestBed.inject(ApplicationRef).whenStable();
    await loadPackagedDocument(serverFirestore, UPDATED_DOCUMENT_PACKAGED);
    await settle();
    expect(values).toEqual([EXISTING_DOCUMENT_DATA]);
    expect(savedData(state)).toEqual(EXISTING_DOCUMENT_DATA);
  });

  it('drops the entry when a later value has pending writes, which cannot be packaged', async () => {
    const state = new TransferState();
    configure('server', state, {});
    const release = TestBed.inject(PendingTasks).add();
    const { values } = collect(() => docData(doc(serverFirestore, FIXTURE_PATH), { transferState: true }));
    await settle();
    expect(savedData(state)).toEqual(EXISTING_DOCUMENT_DATA);
    // A local write while offline makes the listener emit again. Its promise never settles offline.
    setDoc(doc(serverFirestore, FIXTURE_PATH), { ...EXISTING_DOCUMENT_DATA, servings: 9 }).catch(() => undefined);

    await settle();
    expect(values).toEqual([EXISTING_DOCUMENT_DATA, { ...EXISTING_DOCUMENT_DATA, servings: 9 }]);
    expect(savedData(state)).toBeUndefined();
    expect(warn.calls.allArgs().some(([message]) => String(message).includes('pending writes'))).toBe(true);
    release();
  });

  it('gives a TransferState read the values rxfire\'s own docData gives', async () => {
    const variants: { idField?: 'id' }[] = [{}, { idField: 'id' }];
    const references: DocumentReference<any>[] = [
      doc(serverFirestore, FIXTURE_PATH),
      doc(serverFirestore, FIXTURE_PATH).withConverter(recipeConverter),
      doc(serverFirestore, ABSENT_PATH),
    ];
    for (const reference of references) {
      for (const variant of variants) {
        const state = new TransferState();
        configure('server', state, {});
        const first = (readOptions: { idField?: 'id'; transferState?: boolean }) =>
          TestBed.runInInjectionContext(() => firstValueFrom(docData(reference, readOptions)));
        // Without the option the read goes to rxfire's docData. With it, to the one built from rxfire's doc and snapToData.
        const fromRxfire = await first(variant);

        const rebuilt = await first({ ...variant, transferState: true });
        expect(rebuilt).toEqual(fromRxfire);
        // A converter's class instance has to survive on both paths. Object() turns an absent document's undefined into {}.
        expect(Object.getPrototypeOf(Object(rebuilt))).toBe(Object.getPrototypeOf(Object(fromRxfire)));

        // The browser's first value takes a third path, through the snapshot rebuilt from the TransferState entry.
        configure('browser', transferStateFromJson(state.toJson()), {});
        const browserReference: DocumentReference<any> = reference.converter
          ? doc(browserFirestore, reference.path).withConverter(reference.converter)
          : doc(browserFirestore, reference.path);
        const { values } = collect(() => docData(browserReference, { ...variant, transferState: true }));
        expect(values.length).toBe(1);
        expect(values[0]).toEqual(fromRxfire);
        expect(Object.getPrototypeOf(Object(values[0]))).toBe(Object.getPrototypeOf(Object(fromRxfire)));
        opened.unsubscribe();
        opened = new Subscription();
      }
    }
  });

  it('stays a normal live read outside an injection context', async () => {
    const state = new TransferState();
    configure('server', state, { transferState: true });
    const value = await firstValueFrom(docData(doc(serverFirestore, FIXTURE_PATH)));
    expect(value).toEqual(EXISTING_DOCUMENT_DATA);
    expect(state.isEmpty).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  /** Every transfer note the spec's reads produced. */
  const transferNotes = () => warn.calls.allArgs().map(([message]) => String(message)).filter(message => message.includes('transferState:'));

  it('says why when a read asks for the transfer outside an injection context', async () => {
    configure('server', new TransferState(), {});
    await firstValueFrom(docData(doc(serverFirestore, FIXTURE_PATH), { transferState: true }));
    expect(transferNotes()).toEqual([
      `@angular/fire/firestore transferState: not transferring ${FIXTURE_PATH}: docData was called outside an injection context`,
    ]);
  });

  it('says why when a read asks for the transfer and the provider is missing', async () => {
    configure('server', new TransferState(), 'no provider');
    await TestBed.runInInjectionContext(() => firstValueFrom(docData(doc(serverFirestore, FIXTURE_PATH), { transferState: true })));
    expect(transferNotes()).toEqual([
      `@angular/fire/firestore transferState: not transferring ${FIXTURE_PATH}: provideFirestoreTransferState() is not among the application's providers`,
    ]);
  });

  it('says nothing about a read that did not ask for the transfer', async () => {
    configure('server', new TransferState(), 'no provider');
    await TestBed.runInInjectionContext(() => firstValueFrom(docData(doc(serverFirestore, FIXTURE_PATH))));
    await firstValueFrom(docData(doc(serverFirestore, FIXTURE_PATH), { transferState: false }));
    expect(transferNotes()).toEqual([]);
  });
});

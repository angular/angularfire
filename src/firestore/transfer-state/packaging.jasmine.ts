/**
 * @fileoverview Node specs for packaging a snapshot, rebuilding it for a reference, and loading it
 * into a local cache. They run in Node because only the Node build of the Firebase SDK can package
 * a document. No spec reaches a backend. The documents come from the fixtures.
 */

import { deleteApp, initializeApp } from 'firebase/app';
import {
  DocumentReference, DocumentSnapshot, Firestore, FirestoreDataConverter, Query, QuerySnapshot, Timestamp, and, collection,
  collectionGroup, disableNetwork, doc, getDocFromCache, getDocsFromCache, initializeFirestore, limit, limitToLast, loadBundle,
  memoryLocalCache, namedQuery, onSnapshot, or, orderBy, query, queryEqual, setDoc, startAfter, terminate, where,
} from 'firebase/firestore';
import { rando } from '../../utils';
import { PackagedQuery } from './entry';
import {
  QueryPackagingOutcome, asciiBundle, loadPackagedDocument, loadPackagedQuery, packageDocument, packageQuery, rebuildDocument,
  rebuildQuery, sameDocuments,
} from './packaging';
import {
  ACCENTED_DOCUMENT_DATA, ACCENTED_DOCUMENT_PACKAGED, ACCENTED_PATH, EXISTING_DOCUMENT_DATA, EXISTING_DOCUMENT_PACKAGED,
  FIXTURE_PATH, FIXTURE_PROJECT_ID,
} from './testing/fixtures';
import {
  ALL_NOTES_PACKAGED, NOTES_COLLECTION, NOTES_OF_CARNITAS_DATA, NOTES_OF_JALAPENO_DATA, RECIPES_BY_TITLE_DATA,
  RECIPES_BY_TITLE_PACKAGED, RECIPES_BY_TITLE_PACKAGED_AGAIN, RECIPES_COLLECTION, UPDATED_RECIPES_BY_TITLE_PACKAGED,
} from './testing/query-fixtures';

class Recipe {
  constructor(readonly title: string, readonly servings: number) {}
}

const recipeConverter: FirestoreDataConverter<Recipe> = {
  toFirestore: recipe => ({ title: recipe.title, servings: recipe.servings }),
  fromFirestore: snapshot => new Recipe(snapshot.data().title, snapshot.data().servings),
};

function firstEmission<T>(reference: DocumentReference<T>): Promise<DocumentSnapshot<T>> {
  return new Promise((resolve, reject) => {
    const stop = onSnapshot(reference, snapshot => { stop(); resolve(snapshot); }, reject);
  });
}

describe('transfer-state packaging', () => {
  let firestore: Firestore;
  const app = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `packaging-${rando()}`);

  beforeEach(() => {
    firestore = initializeFirestore(app, { localCache: memoryLocalCache() });
  });
  afterEach(() => terminate(firestore));
  afterAll(() => deleteApp(app));

  it('rebuilds the fixture into a genuine snapshot with typed values', () => {
    const rebuilt = rebuildDocument(doc(firestore, FIXTURE_PATH), EXISTING_DOCUMENT_PACKAGED);
    expect(rebuilt.exists()).toBe(true);
    expect(rebuilt.id).toBe('existing');
    expect(rebuilt.data()).toEqual(EXISTING_DOCUMENT_DATA);
    expect(rebuilt.data()?.createdAt instanceof Timestamp).toBe(true);
  });

  it('re-applies the reference converter when rebuilding', () => {
    const rebuilt = rebuildDocument(doc(firestore, FIXTURE_PATH).withConverter(recipeConverter), EXISTING_DOCUMENT_PACKAGED);
    expect(rebuilt.data() instanceof Recipe).toBe(true);
    expect(rebuilt.data()?.servings).toBe(4);
  });

  it('packages a rebuilt snapshot back into the same document', () => {
    const rebuilt = rebuildDocument(doc(firestore, FIXTURE_PATH), EXISTING_DOCUMENT_PACKAGED);
    const outcome = packageDocument(rebuilt);
    if (!('packaged' in outcome) || outcome.packaged === null) {
      fail(`expected a package, got ${JSON.stringify(outcome)}`);
      return;
    }
    expect(outcome.packaged.bundleName).toBe(FIXTURE_PATH);
    expect(rebuildDocument(doc(firestore, FIXTURE_PATH), outcome.packaged).data()).toEqual(EXISTING_DOCUMENT_DATA);
  });

  it('packages text that is not ASCII so that it rebuilds and loads', async () => {
    // The SDK's own loader accepts its raw bundle, which gives a real snapshot to package.
    await disableNetwork(firestore);
    await loadBundle(firestore, ACCENTED_DOCUMENT_PACKAGED.bundle);
    const outcome = packageDocument(await firstEmission(doc(firestore, ACCENTED_PATH)));
    if (!('packaged' in outcome) || outcome.packaged === null) {
      fail(`expected a package, got ${JSON.stringify(outcome)}`);
      return;
    }
    expect(rebuildDocument(doc(firestore, ACCENTED_PATH), outcome.packaged).data()).toEqual(ACCENTED_DOCUMENT_DATA);

    const otherApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `packaging-other-${rando()}`);
    const other = initializeFirestore(otherApp, { localCache: memoryLocalCache() });
    await disableNetwork(other);
    await loadPackagedDocument(other, outcome.packaged);
    expect((await getDocFromCache(doc(other, ACCENTED_PATH))).data()).toEqual(ACCENTED_DOCUMENT_DATA);
    await deleteApp(otherApp);
  });

  it('leaves a bundle that is already ASCII as the SDK wrote it', () => {
    const rebuilt = rebuildDocument(doc(firestore, FIXTURE_PATH), EXISTING_DOCUMENT_PACKAGED);
    spyOn(rebuilt, 'toJSON').and.returnValue(EXISTING_DOCUMENT_PACKAGED);
    expect(packageDocument(rebuilt)).toEqual({ packaged: EXISTING_DOCUMENT_PACKAGED });
  });

  it('rejects, and does not throw, when the packaged form cannot be loaded', async () => {
    await terminate(firestore);
    let thrown: unknown;
    let loading: Promise<void> | undefined;
    try {
      loading = loadPackagedDocument(firestore, EXISTING_DOCUMENT_PACKAGED);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeUndefined();
    await expectAsync(loading ?? Promise.resolve()).toBeRejected();
  });

  it('stores an absent document as the null marker', async () => {
    await disableNetwork(firestore);
    const absent = await firstEmission(doc(firestore, 'transfer-state/absent'));
    expect(absent.exists()).toBe(false);
    expect(packageDocument(absent)).toEqual({ packaged: null });
  });

  it('refuses when toJSON throws', () => {
    const rebuilt = rebuildDocument(doc(firestore, FIXTURE_PATH), EXISTING_DOCUMENT_PACKAGED);
    spyOn(rebuilt, 'toJSON').and.throwError('pending writes');
    const outcome = packageDocument(rebuilt);
    expect('refused' in outcome && outcome.refused).toContain('pending writes');
  });

  it('refuses the browser build placeholder', () => {
    const rebuilt = rebuildDocument(doc(firestore, FIXTURE_PATH), EXISTING_DOCUMENT_PACKAGED);
    spyOn(rebuilt, 'toJSON').and.returnValue({ ...EXISTING_DOCUMENT_PACKAGED, bundle: 'NOT SUPPORTED' });
    const outcome = packageDocument(rebuilt);
    expect('refused' in outcome && outcome.refused).toContain('Node');
  });

  it('loads the packaged form into the local cache', async () => {
    await disableNetwork(firestore);
    const reference = doc(firestore, FIXTURE_PATH);
    await expectAsync(getDocFromCache(reference)).toBeRejected();
    await loadPackagedDocument(firestore, EXISTING_DOCUMENT_PACKAGED);
    expect((await getDocFromCache(reference)).data()).toEqual(EXISTING_DOCUMENT_DATA);
  });
});

describe('transfer-state packaging of query results', () => {
  let firestore: Firestore;
  const app = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `packaging-queries-${rando()}`);
  const recipes = () => collection(firestore, RECIPES_COLLECTION);
  const recipesByTitle = () => query(recipes(), orderBy('title'));
  const notesOf = (recipeId: string, target = firestore) => collection(target, RECIPES_COLLECTION, recipeId, NOTES_COLLECTION);

  /** The fixture as a server writes it: the SDK's raw form rebuilds only when its text is ASCII. */
  const asServerWrites = (packaged: PackagedQuery): PackagedQuery => ({ ...packaged, bundle: asciiBundle(packaged.bundle) });

  function firstResult<T>(target: Query<T>): Promise<QuerySnapshot<T>> {
    return new Promise((resolve, reject) => {
      const stop = onSnapshot(target, snapshot => { stop(); resolve(snapshot); }, reject);
    });
  }

  // Offline, with the fixture's documents in the cache, every query below is answered from the cache.
  beforeEach(async () => {
    firestore = initializeFirestore(app, { localCache: memoryLocalCache() });
    await disableNetwork(firestore);
    await loadPackagedQuery(firestore, RECIPES_BY_TITLE_PACKAGED);
    await loadPackagedQuery(firestore, ALL_NOTES_PACKAGED);
  });
  afterEach(() => terminate(firestore));
  afterAll(() => deleteApp(app));

  it('rebuilds the fixture into a genuine query snapshot, documents in order, for the caller\'s query and converter', () => {
    const rebuilt = rebuildQuery(recipesByTitle(), asServerWrites(RECIPES_BY_TITLE_PACKAGED));
    expect(rebuilt.docs.map(document => document.data())).toEqual(RECIPES_BY_TITLE_DATA);
    expect(rebuilt.docs.map(document => document.ref.path)).toEqual(['carnitas', 'jalapeno', 'tamales'].map(id => `${RECIPES_COLLECTION}/${id}`));

    const converted = rebuildQuery(recipesByTitle().withConverter(recipeConverter), asServerWrites(RECIPES_BY_TITLE_PACKAGED));
    expect(converted.docs.every(document => document.data() instanceof Recipe)).toBe(true);
  });

  it('packages a result into a form that holds its query and rebuilds into its documents', async () => {
    const outcome = packageQuery(await firstResult(recipesByTitle()));
    if (!('packaged' in outcome)) {
      fail(`expected a package, got ${JSON.stringify(outcome)}`);
      return;
    }
    const rebuilt = rebuildQuery(recipesByTitle(), outcome.packaged);
    expect(queryEqual(rebuilt.query, recipesByTitle())).toBe(true);
    expect(rebuilt.docs.map(document => document.data())).toEqual(RECIPES_BY_TITLE_DATA);
  });

  it('packages the queries whose serialized form holds them', async () => {
    const held: Record<string, Query> = {
      'a whole collection': recipes(),
      'a filter': query(recipes(), where('servings', '>=', 4)),
      'a descending order with a limit': query(recipes(), orderBy('title', 'desc'), limit(2)),
      'two filters': query(recipes(), where('servings', '>=', 2), where('servings', '<=', 8)),
      'an or()': query(recipes(), or(where('servings', '==', 2), where('servings', '==', 8))),
      'an and() that holds an or()': query(recipes(), and(where('servings', '>=', 2), or(where('servings', '==', 4), where('servings', '==', 8)))),
      'a cursor': query(recipes(), orderBy('title'), startAfter('D')),
      'a collection group': collectionGroup(firestore, RECIPES_COLLECTION),
      'an empty result': query(recipes(), where('servings', '>', 100)),
    };
    for (const [name, target] of Object.entries(held)) {
      const outcome = packageQuery(await firstResult(target));
      expect('packaged' in outcome).withContext(`${name}: ${JSON.stringify('refused' in outcome ? outcome.refused : '')}`).toBe(true);
    }
  });

  it('refuses the queries whose serialized form holds a different query', async () => {
    const notHeld: Record<string, Query> = {
      'a subcollection with an empty result': query(notesOf('carnitas'), where('text', '==', 'no such note')),
      'a subcollection with limitToLast()': query(notesOf('carnitas'), orderBy('text'), limitToLast(1)),
      'limitToLast()': query(recipes(), orderBy('title'), limitToLast(2)),
      'an and() of two where() filters': query(recipes(), and(where('servings', '>=', 2), where('servings', '<=', 8))),
    };
    for (const [name, target] of Object.entries(notHeld)) {
      const outcome = packageQuery(await firstResult(target));
      expect('refused' in outcome && outcome.refused).withContext(name).toContain('holds a different query');
    }
  });

  it('packages a subcollection query as that query, which the SDK alone writes as a query on a top-level collection', async () => {
    const subcollections: [string, Query, unknown[]][] = [
      ['a bundle that is all ASCII', notesOf('carnitas'), NOTES_OF_CARNITAS_DATA],
      ['a bundle with text outside ASCII', notesOf('jalapeno'), NOTES_OF_JALAPENO_DATA],
      ['a filter', query(notesOf('carnitas'), where('starred', '==', true)), NOTES_OF_CARNITAS_DATA.slice(0, 1)],
    ];
    for (const [name, target, data] of subcollections) {
      const packaged = packagedOrFail(packageQuery(await firstResult(target)));
      const rebuilt = rebuildQuery(target, packaged);
      expect(queryEqual(rebuilt.query, target)).withContext(name).toBe(true);
      expect(rebuilt.docs.map(document => document.data())).withContext(name).toEqual(data);
      expect(packaged.bundle).withContext(name).toBe(asciiBundle(packaged.bundle));
    }
  });

  it('writes a date in a query as text, the form a browser sends the backend', async () => {
    const since = Timestamp.fromMillis(1767225600007);
    const sinceAsText = '2026-01-01T00:00:00.007000000Z';
    const dated: Record<string, [Query, string]> = {
      'a Timestamp in a filter': [query(recipes(), where('addedAt', '>=', since)), sinceAsText],
      'a Date in a filter': [query(recipes(), where('addedAt', '>=', since.toDate())), sinceAsText],
      'a Timestamp in a list': [query(recipes(), where('addedAt', 'in', [since])), sinceAsText],
      'a Timestamp in a cursor': [query(recipes(), orderBy('addedAt'), startAfter(since)), sinceAsText],
      'a whole second': [query(recipes(), where('addedAt', '>=', new Date('2026-01-01T00:00:00Z'))), '2026-01-01T00:00:00.000000000Z'],
      'a date before 1970': [query(recipes(), where('addedAt', '<', new Date('1969-07-20T20:17:40.500Z'))), '1969-07-20T20:17:40.500000000Z'],
    };
    for (const [name, [target, text]] of Object.entries(dated)) {
      const packaged = packagedOrFail(packageQuery(await firstResult(target)));
      expect(packaged.bundle).withContext(name).toContain(`"timestampValue":"${text}"`);
      expect(packaged.bundle).withContext(name).not.toContain('"timestampValue":{');
      expect(queryEqual(rebuildQuery(target, packaged).query, target)).withContext(name).toBe(true);
    }
  });

  it('does not let a repaired subcollection query pass for the top-level collection of that name or for another parent', async () => {
    const rebuilt = rebuildQuery(notesOf('carnitas'), packagedOrFail(packageQuery(await firstResult(notesOf('carnitas'))))).query;
    expect(queryEqual(rebuilt, collection(firestore, NOTES_COLLECTION))).toBe(false);
    expect(queryEqual(rebuilt, notesOf('jalapeno'))).toBe(false);
    expect(queryEqual(rebuilt, collectionGroup(firestore, NOTES_COLLECTION))).toBe(false);
  });

  it('loads a repaired subcollection result into the local cache together with its own query', async () => {
    const packaged = packagedOrFail(packageQuery(await firstResult(notesOf('carnitas'))));
    const otherApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `packaging-notes-other-${rando()}`);
    const other = initializeFirestore(otherApp, { localCache: memoryLocalCache() });
    await disableNetwork(other);

    await loadPackagedQuery(other, packaged);
    expect((await getDocsFromCache(notesOf('carnitas', other))).docs.map(document => document.data())).toEqual(NOTES_OF_CARNITAS_DATA);
    const loaded = await namedQuery(other, packaged.bundleName);
    expect(loaded !== null && queryEqual(loaded, notesOf('carnitas', other))).toBe(true);
    await deleteApp(otherApp);
  });

  it('refuses a result with a write the backend has not confirmed', async () => {
    // Its promise never settles offline.
    setDoc(doc(firestore, RECIPES_COLLECTION, 'carnitas'), { title: 'Carnitas', servings: 9 }).catch(() => undefined);

    const outcome = packageQuery(await firstResult(recipesByTitle()));
    expect('refused' in outcome && outcome.refused).toContain('pending writes');
  });

  it('refuses the browser build placeholder', async () => {
    const result = await firstResult(recipesByTitle());
    spyOn(result, 'toJSON').and.returnValue({ ...RECIPES_BY_TITLE_PACKAGED, bundle: 'NOT SUPPORTED' });
    const outcome = packageQuery(result);
    expect('refused' in outcome && outcome.refused).toContain('Node');
  });

  it('refuses a serialized form it cannot rebuild', async () => {
    const result = await firstResult(recipesByTitle());
    spyOn(result, 'toJSON').and.returnValue({ ...RECIPES_BY_TITLE_PACKAGED, bundle: '12{"broken":tru' });
    const outcome = packageQuery(result);
    expect('refused' in outcome && outcome.refused).toContain('rebuilding the serialized query threw');
  });

  it('tells a result with the same documents from one with a changed or an added document', async () => {
    const transferred = rebuildQuery(recipesByTitle(), asServerWrites(RECIPES_BY_TITLE_PACKAGED));
    expect(sameDocuments(await firstResult(recipesByTitle()), transferred)).toBe(true);
    expect(sameDocuments(rebuildQuery(recipesByTitle(), asServerWrites(RECIPES_BY_TITLE_PACKAGED_AGAIN)), transferred)).toBe(true);
    expect(sameDocuments(rebuildQuery(recipesByTitle(), asServerWrites(UPDATED_RECIPES_BY_TITLE_PACKAGED)), transferred)).toBe(false);

    const reversed = rebuildQuery(query(recipes(), orderBy('title', 'desc')), packagedOrFail(packageQuery(await firstResult(query(recipes(), orderBy('title', 'desc'))))));
    expect(reversed.size).toBe(transferred.size);
    expect(sameDocuments(reversed, transferred)).toBe(false);
  });

  it('loads a packaged result into the local cache together with its query', async () => {
    const otherApp = initializeApp({ projectId: FIXTURE_PROJECT_ID }, `packaging-queries-other-${rando()}`);
    const other = initializeFirestore(otherApp, { localCache: memoryLocalCache() });
    await disableNetwork(other);
    const target = query(collection(other, RECIPES_COLLECTION), orderBy('title'));
    expect((await getDocsFromCache(target)).size).toBe(0);

    const packaged = asServerWrites(RECIPES_BY_TITLE_PACKAGED);
    await loadPackagedQuery(other, packaged);
    expect((await getDocsFromCache(target)).docs.map(document => document.data())).toEqual(RECIPES_BY_TITLE_DATA);
    const loaded = await namedQuery(other, packaged.bundleName);
    expect(loaded !== null && queryEqual(loaded, target)).toBe(true);
    await deleteApp(otherApp);
  });
});

function packagedOrFail(outcome: QueryPackagingOutcome): PackagedQuery {
  if (!('packaged' in outcome)) {
    throw new Error(`expected a package, got ${JSON.stringify(outcome)}`);
  }
  return outcome.packaged;
}

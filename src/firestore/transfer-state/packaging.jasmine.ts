/**
 * @fileoverview Node specs for packaging a snapshot, rebuilding it for a reference, and loading it
 * into a local cache. They run in Node because only the Node build of the Firebase SDK can package
 * a document. No spec reaches a backend. The documents come from the fixtures.
 */

import { deleteApp, initializeApp } from 'firebase/app';
import {
  DocumentReference, DocumentSnapshot, Firestore, FirestoreDataConverter, Timestamp, disableNetwork, doc,
  getDocFromCache, initializeFirestore, loadBundle, memoryLocalCache, onSnapshot, terminate,
} from 'firebase/firestore';
import { rando } from '../../utils';
import { loadPackagedDocument, packageDocument, rebuildDocument } from './packaging';
import {
  ACCENTED_DOCUMENT_DATA, ACCENTED_DOCUMENT_PACKAGED, ACCENTED_PATH, EXISTING_DOCUMENT_DATA, EXISTING_DOCUMENT_PACKAGED,
  FIXTURE_PATH, FIXTURE_PROJECT_ID,
} from './testing/fixtures';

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

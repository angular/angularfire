/**
 * @fileoverview Node specs for reading a Firestore instance's project id and database id, for the
 * default database and for a named one.
 */

import { deleteApp, initializeApp } from 'firebase/app';
import { initializeFirestore, memoryLocalCache, terminate } from 'firebase/firestore';
import { firestoreIdentity } from './identity';

describe('firestoreIdentity', () => {
  const app = initializeApp({ projectId: 'demo-123' }, 'identity-spec');

  afterAll(() => deleteApp(app));

  it('reads the project id and the default database id', async () => {
    const firestore = initializeFirestore(app, { localCache: memoryLocalCache() });
    expect(firestoreIdentity(firestore)).toEqual({ projectId: 'demo-123', databaseId: '(default)' });
    await terminate(firestore);
  });

  it('reads a named database id', async () => {
    const firestore = initializeFirestore(app, { localCache: memoryLocalCache() }, 'second');
    expect(firestoreIdentity(firestore)).toEqual({ projectId: 'demo-123', databaseId: 'second' });
    await terminate(firestore);
  });
});

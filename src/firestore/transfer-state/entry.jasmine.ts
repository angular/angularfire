/**
 * @fileoverview Node specs for the TransferState entry format: the empty store, an entry's id, and the check
 * that a value is a packaged document.
 */

import { PackagedDocument, TRANSFER_FORMAT_VERSION, asPackagedDocument, documentEntryId, emptyStore } from './entry';

describe('transfer-state entry', () => {
  const packaged: PackagedDocument = {
    type: 'firestore/documentSnapshot/1.0',
    bundle: 'abc',
    bundleSource: 'DocumentSnapshot',
    bundleName: 'recipes/1',
  };

  it('narrows a well-formed toJSON() result', () => {
    expect(asPackagedDocument(packaged)).toEqual(packaged);
  });

  it('refuses the browser build placeholder, an empty bundle, and a query bundle', () => {
    expect(asPackagedDocument({ ...packaged, bundle: 'NOT SUPPORTED' })).toBeUndefined();
    expect(asPackagedDocument({ ...packaged, bundle: '' })).toBeUndefined();
    expect(asPackagedDocument({ ...packaged, bundleSource: 'QuerySnapshot' })).toBeUndefined();
    expect(asPackagedDocument({})).toBeUndefined();
  });

  it('builds ids that separate projects, databases and paths', () => {
    expect(documentEntryId('p', '(default)', 'a/b')).toBe('p|(default)|a/b');
    expect(documentEntryId('p', 'other', 'a/b')).not.toBe(documentEntryId('p', '(default)', 'a/b'));
  });

  it('starts an empty store at the current format version', () => {
    expect(emptyStore()).toEqual({ version: TRANSFER_FORMAT_VERSION, documents: {}, queries: [] });
  });
});

/**
 * @fileoverview The format of what a server render writes into the page for the browser to pick
 * up. Each transferred document is one TransferState entry. All entries of a page live in one store, under
 * one key of Angular's `TransferState`. The functions here build that store, compute an entry's id,
 * and check that a value read back from JSON is a packaged document.
 */

import { makeStateKey } from '@angular/core';

export const TRANSFER_FORMAT_VERSION = 1;

/** What DocumentSnapshot.toJSON() returns for a document that exists. */
export interface PackagedDocument {
  type: string;
  bundle: string;
  bundleSource: 'DocumentSnapshot';
  bundleName: string;
}

export interface DocumentEntry {
  path: string;
  projectId: string;
  databaseId: string;

  /** Milliseconds since the epoch on the server's clock. */
  createdAt: number;

  /** null marks a document the server found absent. */
  packaged: PackagedDocument | null;
}

export interface TransferStore {
  version: number;
  documents: Record<string, DocumentEntry>;
}

export const TRANSFER_STATE_KEY = makeStateKey<TransferStore>('@angular/fire/firestore');

/** The store a server render starts from, before it has saved any document. */
export function emptyStore(): TransferStore {
  return { version: TRANSFER_FORMAT_VERSION, documents: {} };
}

/**
 * The key of a document's TransferState entry in the store. The server and the browser compute the same id
 * only when the project, the database and the document path all match.
 */
export function documentEntryId(projectId: string, databaseId: string, path: string): string {
  return `${projectId}|${databaseId}|${path}`;
}

// The browser build of the SDK writes this instead of a bundle.
const BROWSER_BUILD_PLACEHOLDER = 'NOT SUPPORTED';

/**
 * Narrows a value to a packaged document, field by field.
 *
 * @returns undefined when the value is not one. That includes what the browser build of the SDK
 * returns from `toJSON()`, which holds a placeholder where the bundle would be.
 */
export function asPackagedDocument(value: object): PackagedDocument | undefined {
  if (!('type' in value) || !('bundle' in value) || !('bundleSource' in value) || !('bundleName' in value)) {
    return undefined;
  }
  const { type, bundle, bundleSource, bundleName } = value;
  if (typeof type !== 'string' || typeof bundle !== 'string' || typeof bundleName !== 'string') {
    return undefined;
  }
  if (bundleSource !== 'DocumentSnapshot' || bundle === '' || bundle === BROWSER_BUILD_PLACEHOLDER) {
    return undefined;
  }
  return { type, bundle, bundleSource, bundleName };
}

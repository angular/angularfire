/**
 * @fileoverview The format of what a server render writes into the page for the browser to pick
 * up. Each transferred document or query result is one TransferState entry. All entries of a page
 * live in one store, under one key of Angular's `TransferState`. The functions here build that
 * store, compute a document entry's id, and check that a value read back from JSON is a packaged
 * document or a packaged query result.
 */

import { makeStateKey } from '@angular/core';

export const TRANSFER_FORMAT_VERSION = 2;

/** What DocumentSnapshot.toJSON() returns for a document that exists. */
export interface PackagedDocument {
  type: string;
  bundle: string;
  bundleSource: 'DocumentSnapshot';
  bundleName: string;
}

/** What QuerySnapshot.toJSON() returns. Its bundle holds the query as well as the documents. */
export interface PackagedQuery {
  type: string;
  bundle: string;
  bundleSource: 'QuerySnapshot';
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

export interface QueryEntry {
  projectId: string;
  databaseId: string;

  /** Milliseconds since the epoch on the server's clock. */
  createdAt: number;

  /** True when the server's own cache answered the read, so no single read of the backend stands behind the result. */
  fromCache: boolean;

  packaged: PackagedQuery;
}

export interface TransferStore {
  version: number;
  documents: Record<string, DocumentEntry>;

  /** A query has no path to key it by, so the browser finds a read's entry by comparing queries. */
  queries: QueryEntry[];
}

export const TRANSFER_STATE_KEY = makeStateKey<TransferStore>('@angular/fire/firestore');

/** The store a server render starts from, before it has saved anything. */
export function emptyStore(): TransferStore {
  return { version: TRANSFER_FORMAT_VERSION, documents: {}, queries: [] };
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

interface PackagedFields {
  type: string;
  bundle: string;
  bundleSource: unknown;
  bundleName: string;
}

/**
 * Reads the four fields of a packaged snapshot, field by field.
 *
 * @returns undefined when the value does not hold them. That includes what the browser build of
 * the SDK returns from `toJSON()`, which holds a placeholder where the bundle would be.
 */
function packagedFields(value: object): PackagedFields | undefined {
  if (!('type' in value) || !('bundle' in value) || !('bundleSource' in value) || !('bundleName' in value)) {
    return undefined;
  }
  const { type, bundle, bundleSource, bundleName } = value;
  if (typeof type !== 'string' || typeof bundle !== 'string' || typeof bundleName !== 'string') {
    return undefined;
  }
  if (bundle === '' || bundle === BROWSER_BUILD_PLACEHOLDER) {
    return undefined;
  }
  return { type, bundle, bundleSource, bundleName };
}

/** Narrows a value to a packaged document, or returns undefined when it is not one. */
export function asPackagedDocument(value: object): PackagedDocument | undefined {
  const fields = packagedFields(value);
  if (fields?.bundleSource !== 'DocumentSnapshot') {
    return undefined;
  }
  return { type: fields.type, bundle: fields.bundle, bundleSource: 'DocumentSnapshot', bundleName: fields.bundleName };
}

/** Narrows a value to a packaged query result, or returns undefined when it is not one. */
export function asPackagedQuery(value: object): PackagedQuery | undefined {
  const fields = packagedFields(value);
  if (fields?.bundleSource !== 'QuerySnapshot') {
    return undefined;
  }
  return { type: fields.type, bundle: fields.bundle, bundleSource: 'QuerySnapshot', bundleName: fields.bundleName };
}

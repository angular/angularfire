/**
 * @fileoverview The options, the engine's interface and the injection tokens of the Firestore
 * transfer state. The reading functions reach the engine through this file only, so an application
 * that never calls `provideFirestoreTransferState()` does not bundle the engine.
 */

import { InjectionToken } from '@angular/core';
import { DocumentReference, DocumentSnapshot, Query, QuerySnapshot } from 'firebase/firestore';
import { Observable } from 'rxjs';

export interface FirestoreTransferStateOptions {
  /** Transfer every supported read unless it passes `transferState: false`. Default false. */
  transferState?: boolean;

  /** Milliseconds after which the browser ignores a TransferState entry. No limit by default. */
  maxAge?: number;
}

export interface TransferredDocument<T> {
  /** undefined means the server found no document at that path. */
  snapshot: DocumentSnapshot<T> | undefined;

  /** Settles once the packaged form is in the local cache, or at once when there is nothing to load. Never rejects. */
  cached: Promise<void>;

  /** Whether a live snapshot holds the same version of the document as the transferred one. */
  repeats(live: DocumentSnapshot<T>): boolean;
}

export interface TransferredQuery<T> {
  /** The server's result, rebuilt for the caller's query and its converter. */
  snapshot: QuerySnapshot<T>;

  /** Settles once the packaged form is in the local cache, or at once when there is nothing to load. Never rejects. */
  cached: Promise<void>;

  /** Whether a live result holds the same documents, at the same versions and in the same order, as the transferred one. */
  repeats(live: QuerySnapshot<T>): boolean;
}

export interface FirestoreTransferStateEngine {
  readonly isServer: boolean;
  readonly transfersByDefault: boolean;

  /** Server only. The read's snapshots, each saved as its document's TransferState entry, until the application first reports stable. */
  saveUntilStable<T>(live: Observable<DocumentSnapshot<T>>): Observable<DocumentSnapshot<T>>;

  /** Browser only. The TransferState entry for a document while entries are being served, or undefined when there is none to serve. */
  readDocument<T>(ref: DocumentReference<T>): TransferredDocument<T> | undefined;

  /** Server only. The read's query results, each saved as its query's TransferState entry, until the application first reports stable. */
  saveQueryUntilStable<T>(live: Observable<QuerySnapshot<T>>): Observable<QuerySnapshot<T>>;

  /** Browser only. The TransferState entry for a query while entries are being served, or undefined when there is none to serve. */
  readQuery<T>(query: Query<T>): TransferredQuery<T> | undefined;
}

export const FIRESTORE_TRANSFER_STATE = new InjectionToken<FirestoreTransferStateEngine>('angularfire2.firestore-transfer-state');

export const FIRESTORE_TRANSFER_STATE_OPTIONS = new InjectionToken<FirestoreTransferStateOptions>('angularfire2.firestore-transfer-state-options');

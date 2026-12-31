/**
 * @fileoverview AngularFire's `collectionData`. Without the transfer state it is rxfire's
 * `collectionData` behind AngularFire's zone wrapper, as before. With it, a server render saves
 * the query's result into the page's `<script id="ng-state">` element, and the browser's read
 * delivers that copy first and then follows the live query.
 */

import { DocumentData, Query, QuerySnapshot, SnapshotOptions } from 'firebase/firestore';
import { snapToData } from 'rxfire/firestore';
import { Observable, concat, defer, from, of } from 'rxjs';
import { map, skipWhile, switchMap } from 'rxjs/operators';
import { fromRef, collectionData as rxfireCollectionData } from '../rxfire';
import { describeQuery } from './note';
import { engineForRead } from './transfer-read';

export type CollectionDataOptions<T, U extends string = never> = {
  idField?: (U | keyof T) & keyof NonNullable<T>;
  transferState?: boolean;
} & SnapshotOptions;

/** One document's value as rxfire's `collectionData` types it. */
type DocumentValue<T, U extends string> = (T & Record<U, string>) | NonNullable<T>;

/** rxfire's mapping of a query result, with the types rxfire's `collectionData` gives it: `snapToData` on each document. */
function documentValues<T, U extends string>(
  snapshot: QuerySnapshot<T>,
  options: { idField?: (U | keyof T) & keyof NonNullable<T> } & SnapshotOptions,
): DocumentValue<T, U>[];
function documentValues(snapshot: QuerySnapshot<any>, options: { idField?: any } & SnapshotOptions): any[] {
  return snapshot.docs.map(document => snapToData(document, options));
}

/**
 * Reads the documents a query matches and keeps listening to it. Emits an array of the documents'
 * data, in the query's order.
 *
 * A TransferState read is one that passes `transferState: true`, or any read in automatic mode
 * that does not pass `false`. It differs in two places. On the server every value is also saved
 * into the page, until the application first reports stable. In the browser the first value is the
 * saved copy, emitted inside `subscribe()`, and the listener's repeats of those same documents are
 * dropped.
 *
 * Some queries are not transferred and stay ordinary live reads, among them a query with
 * `limitToLast()`, an `and()` of plain `where()` filters, and a query on a subcollection whose
 * result is empty. A query built from a value that differs between the server and the browser,
 * the current time for example, is saved by the server and not found by the browser. A
 * development-mode note says so in each case.
 *
 * @param options `transferState` asks for the transfer, or declines it, for this read alone. Left
 * out, the mode given to `provideFirestoreTransferState()` decides. The other options are rxfire's.
 */
export function collectionData<T = DocumentData, U extends string = never>(
  query: Query<T>,
  options: CollectionDataOptions<T, U> = {},
): Observable<DocumentValue<T, U>[]> {
  const { transferState, ...snapshotOptions } = options;
  const engine = engineForRead(transferState, describeQuery(query), 'collectionData');
  if (!engine) {
    return rxfireCollectionData<T, U>(query, snapshotOptions);
  }
  const toData = (snapshot: QuerySnapshot<T>) => documentValues<T, U>(snapshot, snapshotOptions);

  // Built here, inside the caller's injection context, so the zone wrapper can register it.
  const live = fromRef(query, { includeMetadataChanges: true });

  if (engine.isServer) {
    return engine.saveQueryUntilStable(live).pipe(map(toData));
  }
  // Asked at each subscription, so one made after the page has loaded starts from the current result.
  return defer(() => {
    const transferred = engine.readQuery(query);
    if (!transferred) {
      return live.pipe(map(toData));
    }
    // The listener starts by repeating the transferred documents, from the cache and again once the backend confirms them.
    const changes = from(transferred.cached).pipe(
      switchMap(() => live),
      skipWhile(snapshot => transferred.repeats(snapshot)),
      map(toData),
    );

    return concat(of(transferred.snapshot).pipe(map(toData)), changes);
  });
}

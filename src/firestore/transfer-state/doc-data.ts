/**
 * @fileoverview AngularFire's `docData`. Without the transfer state it is rxfire's `docData`
 * behind AngularFire's zone wrapper, as before. With it, a server render saves the document into
 * the page's `<script id="ng-state">` element, and the browser's read delivers that copy first and
 * then follows the live document.
 */

import { DocumentData, DocumentReference, DocumentSnapshot, SnapshotOptions } from 'firebase/firestore';
import { snapToData } from 'rxfire/firestore';
import { Observable, concat, defer, from, of } from 'rxjs';
import { map, skipWhile, switchMap } from 'rxjs/operators';
import { docSnapshots, docData as rxfireDocData } from '../rxfire';
import { engineForRead } from './transfer-read';

export type DocDataOptions<R> = { idField?: keyof R; transferState?: boolean } & SnapshotOptions;

/**
 * Reads one document and keeps listening to it. Emits the document's data, or `undefined` while
 * the document does not exist.
 *
 * A TransferState read is one that passes `transferState: true`, or any read in automatic mode
 * that does not pass `false`. It differs in two places. On the server every value is also saved
 * into the page, until the application first reports stable. In the browser the first value is the
 * saved copy, emitted inside `subscribe()`, and the listener's repeats of that same version are
 * dropped.
 *
 * @param options `transferState` asks for the transfer, or declines it, for this read alone. Left
 * out, the mode given to `provideFirestoreTransferState()` decides. The other options are rxfire's.
 */
export function docData<T = DocumentData, R extends T = T>(
  ref: DocumentReference<T>,
  options: DocDataOptions<R> = {},
): Observable<T | R | undefined> {
  const { transferState, ...snapshotOptions } = options;
  const engine = engineForRead(transferState, ref.path, 'docData');
  if (!engine) {
    return rxfireDocData<T, R>(ref, snapshotOptions);
  }
  const toData = (snapshot: DocumentSnapshot<T> | undefined) => (snapshot ? snapToData<T, R>(snapshot, snapshotOptions) : undefined);
  // Built here, inside the caller's injection context, so the zone wrapper can register it.
  const live = docSnapshots(ref);

  if (engine.isServer) {
    return engine.saveUntilStable(live).pipe(map(toData));
  }
  // Asked at each subscription, so one made after the page has loaded starts from the current document.
  return defer(() => {
    const transferred = engine.readDocument(ref);
    if (!transferred) {
      return live.pipe(map(toData));
    }
    // The listener starts by repeating the transferred document, from the cache and again once the backend confirms it.
    const changes = from(transferred.cached).pipe(
      switchMap(() => live),
      skipWhile(snapshot => transferred.repeats(snapshot)),
      map(toData),
    );

    return concat(of(transferred.snapshot).pipe(map(toData)), changes);
  });
}

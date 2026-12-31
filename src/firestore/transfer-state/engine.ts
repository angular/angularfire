/**
 * @fileoverview The engine behind the Firestore transfer state, one instance per application.
 *
 * On the server it saves every snapshot a TransferState read delivers as that document's or that
 * query's TransferState entry in Angular's `TransferState`, until the application first reports
 * stable, which is when Angular turns the page into HTML.
 *
 * In the browser it takes the TransferState entries out of `TransferState` at startup and serves them to
 * the reads that ask, until the application first reports stable after it has bootstrapped. The
 * comments below call that period the serving window. It also loads each served document or query
 * result into the local Firestore cache, so the live listener starts from it.
 *
 * A document's entry is found by its path. A query has no path, so the browser rebuilds the query
 * each entry holds and compares it with the read's query.
 */

import { isPlatformServer } from '@angular/common';
import { ApplicationRef, Injectable, NgZone, PLATFORM_ID, PendingTasks, TransferState, inject } from '@angular/core';
import {
  DocumentReference, DocumentSnapshot, Firestore, Query, QuerySnapshot, getDocFromCache, getDocsFromCache, queryEqual,
  querySnapshotFromJSON, snapshotEqual,
} from 'firebase/firestore';
import { Observable } from 'rxjs';
import { filter, first, tap } from 'rxjs/operators';
import {
  PackagedDocument, PackagedQuery, QueryEntry, TRANSFER_FORMAT_VERSION, TRANSFER_STATE_KEY, TransferStore, documentEntryId, emptyStore,
} from './entry';
import { FirestoreIdentity, firestoreIdentity } from './identity';
import { describeQuery, transferNote } from './note';
import {
  loadPackagedDocument, loadPackagedQuery, packageDocument, packageQuery, rebuildDocument, rebuildQuery, sameDocuments, withoutConverter,
} from './packaging';
import { FIRESTORE_TRANSFER_STATE_OPTIONS, FirestoreTransferStateEngine, TransferredDocument, TransferredQuery } from './token';

const PAYLOAD_NOTE_CHARACTERS = 100_000;

/** How long a server render waits for the backend to confirm a query result that the server's own cache answered first. */
const CONFIRMATION_WAIT_MILLISECONDS = 2_000;

@Injectable()
export class ɵFirestoreTransferStateEngine implements FirestoreTransferStateEngine {
  readonly isServer = isPlatformServer(inject(PLATFORM_ID));
  readonly transfersByDefault: boolean;

  private readonly transferState = inject(TransferState);
  private readonly ngZone = inject(NgZone);
  private readonly applicationRef = inject(ApplicationRef);
  private readonly pendingTasks = inject(PendingTasks);
  private readonly maxAge: number;
  private readonly asked = new Set<string | QueryEntry>();
  private loads = new WeakMap<Firestore, Map<string | QueryEntry, Promise<void>>>();
  private rebuiltQueries = new WeakMap<Firestore, Map<QueryEntry, Query | undefined>>();

  // Server only. The query at each index is the one whose entry sits at that index of store.queries.
  private readonly savedQueries: Query[] = [];

  private store: TransferStore | undefined;
  private windowArmed = false;
  private windowOpen = true;
  private stableWatched = false;
  private applicationWasStable = false;

  /** Reads the provider's options and, in the browser, takes the page's entries out of Angular's `TransferState`. */
  constructor() {
    // The options given to provideFirestoreTransferState() set the mode and how old an entry may be.
    const options = inject(FIRESTORE_TRANSFER_STATE_OPTIONS);
    this.transfersByDefault = options.transferState === true;
    this.maxAge = options.maxAge ?? Infinity;

    // The server has nothing to read. It creates its store when it saves the first entry.
    if (this.isServer) {
      return;
    }

    // Taken out of TransferState, so this engine holds the only copy and can discard it when the serving window closes.
    const carried = this.transferState.get(TRANSFER_STATE_KEY, null);
    this.transferState.remove(TRANSFER_STATE_KEY);

    // The page carries no store when the server transferred nothing.
    if (carried === null) {
      return;
    }

    // Entries written in another format are not read. Every read then stays an ordinary read.
    if (carried.version !== TRANSFER_FORMAT_VERSION) {
      transferNote(`ignoring TransferState entries written in format ${carried.version}, this build reads format ${TRANSFER_FORMAT_VERSION}`);
      return;
    }

    this.store = carried;
  }

  /**
   * Server only. Passes a read's snapshots through and saves each one as its document's page
   * entry, until the application first reports stable. A snapshot that arrives after that is
   * neither delivered nor saved.
   */
  saveUntilStable<T>(live: Observable<DocumentSnapshot<T>>): Observable<DocumentSnapshot<T>> {
    return this.untilStable(live, snapshot => this.saveDocument(snapshot), snapshot => this.forgetDocument(snapshot));
  }

  /**
   * Server only. Passes a read's query results through and saves each one as its query's
   * TransferState entry, until the application first reports stable. A result that arrives after
   * that is neither delivered nor saved.
   */
  saveQueryUntilStable<T>(live: Observable<QuerySnapshot<T>>): Observable<QuerySnapshot<T>> {
    return this.untilConfirmed(this.untilStable(live, snapshot => this.saveQuery(snapshot), snapshot => this.forgetQuery(snapshot)));
  }

  /**
   * Holds the render open until the backend has confirmed a query's result. A server that keeps
   * running answers a query from its own cache first, with documents an earlier render read, and
   * Angular would turn the page into HTML on that first value. The wait also ends when the read
   * ends, or after `CONFIRMATION_WAIT_MILLISECONDS`.
   */
  private untilConfirmed<T>(results: Observable<QuerySnapshot<T>>): Observable<QuerySnapshot<T>> {
    return new Observable<QuerySnapshot<T>>(subscriber => {
      const release = this.pendingTasks.add();
      const timer = this.ngZone.runOutsideAngular(() => setTimeout(release, CONFIRMATION_WAIT_MILLISECONDS));
      const stopWaiting = () => {
        clearTimeout(timer);
        release();
      };
      const subscription = results.subscribe({
        next: snapshot => {
          subscriber.next(snapshot);

          // Must come after the value is delivered, so the change detection it schedules keeps the application unstable.
          if (!snapshot.metadata.fromCache) {
            stopWaiting();
          }
        },
        error: error => {
          subscriber.error(error);
          stopWaiting();
        },
        complete: () => {
          subscriber.complete();
          stopWaiting();
        },
      });
      return () => {
        subscription.unsubscribe();
        stopWaiting();
      };
    });
  }

  /**
   * Passes a server read's snapshots through, saving each one, until the application first reports
   * stable. A read that fails before then has its entry removed.
   */
  private untilStable<Snapshot>(
    live: Observable<Snapshot>,
    save: (snapshot: Snapshot) => void,
    forget: (snapshot: Snapshot) => void,
  ): Observable<Snapshot> {
    return new Observable<Snapshot>(subscriber => {
      let lastSaved: Snapshot | undefined;

      // The server serializes the page right after the first stable report, so a later snapshot could reach the TransferState entry and not the HTML.
      const untilStable = filter<Snapshot>(() => !this.applicationWasStable);

      const saveOrForget = tap<Snapshot>({
        next: snapshot => {
          lastSaved = snapshot;
          save(snapshot);
        },
        error: () => {
          // The caller receives the error, so an entry holding the earlier value would disagree with the HTML.
          if (lastSaved !== undefined && !this.applicationWasStable) {
            forget(lastSaved);
          }
        },
      });
      const subscription = live.pipe(untilStable, saveOrForget).subscribe(subscriber);

      // Must stay after the subscribe above. The read holds the application unstable from there, so only a later stable report counts.
      this.watchForStable();

      return subscription;
    });
  }

  /**
   * Browser only. Looks up a document's TransferState entry while the serving window is open, and starts
   * loading the document into the local cache.
   *
   * @returns undefined when there is nothing to serve: on the server, once the window has closed,
   * or when the page holds no usable entry for this document.
   */
  readDocument<T>(ref: DocumentReference<T>): TransferredDocument<T> | undefined {
    if (this.isServer) {
      return undefined;
    }
    if (!this.store || !this.windowOpen) {
      return undefined;
    }
    const identity = firestoreIdentity(ref.firestore);
    if (!identity) {
      return undefined;
    }
    const id = documentEntryId(identity.projectId, identity.databaseId, ref.path);
    const entry = this.store.documents[id];
    if (!entry) {
      transferNote(`no TransferState entry for ${ref.path}, the server did not transfer this read`);
      return undefined;
    }
    this.asked.add(id);
    if (Date.now() - entry.createdAt > this.maxAge) {
      transferNote(`the TransferState entry for ${ref.path} is older than maxAge, ignoring it`);
      return undefined;
    }
    const packaged = entry.packaged;
    if (packaged === null) {
      // A copy still in the cache is older than the server's finding that the document is absent.
      const repeats = (live: DocumentSnapshot<T>) => !live.exists() || (live.metadata.fromCache && !live.metadata.hasPendingWrites);

      return { snapshot: undefined, cached: Promise.resolve(), repeats };
    }
    let snapshot: DocumentSnapshot<T>;
    try {
      snapshot = rebuildDocument(ref, packaged);
    } catch (error) {
      transferNote(`could not rebuild the TransferState entry for ${ref.path}, listening normally: ${String(error)}`);
      return undefined;
    }
    const cached = this.loadOnce(ref.firestore, id, ref.path, () => this.loadUnlessCached(snapshot, packaged));

    return { snapshot, cached, repeats: live => snapshotEqual(live, snapshot) };
  }

  /**
   * Browser only. Looks up a query's TransferState entry while the serving window is open, and
   * starts loading its result into the local cache.
   *
   * @returns undefined when there is nothing to serve: on the server, once the window has closed,
   * or when the page holds no usable entry for this query.
   */
  readQuery<T>(query: Query<T>): TransferredQuery<T> | undefined {
    if (this.isServer) {
      return undefined;
    }
    if (!this.store || !this.windowOpen) {
      return undefined;
    }
    const identity = firestoreIdentity(query.firestore);
    if (!identity) {
      return undefined;
    }
    const entry = this.queryEntryFor(query, identity, this.store.queries);
    if (!entry) {
      transferNote(`no TransferState entry for ${describeQuery(query)}. The server did not transfer this read, or its query held other values than this one, the current time for example`);
      return undefined;
    }
    this.asked.add(entry);
    if (Date.now() - entry.createdAt > this.maxAge) {
      transferNote(`the TransferState entry for ${describeQuery(query)} is older than maxAge, ignoring it`);
      return undefined;
    }
    const snapshot = rebuildQuery(query, entry.packaged);
    if (snapshot.empty) {
      // A result still in the cache is older than the server's finding that the query matches nothing.
      const repeats = (live: QuerySnapshot<T>) => live.empty || (live.metadata.fromCache && !live.metadata.hasPendingWrites);

      // An empty result has no documents for the cache and no read time for the listener to continue from.
      return { snapshot, cached: Promise.resolve(), repeats };
    }

    // No single read of the backend stands behind a result the server's cache answered, so the listener must not continue from it.
    const cached = entry.fromCache
      ? Promise.resolve()
      : this.loadOnce(query.firestore, entry, describeQuery(query), () => this.loadQueryUnlessCached(query, snapshot, entry.packaged));

    return { snapshot, cached, repeats: live => sameDocuments(live, snapshot) };
  }

  /** The entry whose query equals the read's query, among the entries written for the same project and database. */
  private queryEntryFor<T>(query: Query<T>, identity: FirestoreIdentity, entries: QueryEntry[]): QueryEntry | undefined {
    const wanted = withoutConverter(query);
    return entries.find(entry => {
      if (entry.projectId !== identity.projectId || entry.databaseId !== identity.databaseId) {
        return false;
      }
      const rebuilt = this.rebuiltQueryOf(entry, query.firestore);
      return rebuilt !== undefined && queryEqual(wanted, rebuilt);
    });
  }

  /** The query an entry holds, rebuilt once for each Firestore instance. undefined when the entry cannot be rebuilt. */
  private rebuiltQueryOf(entry: QueryEntry, firestore: Firestore): Query | undefined {
    const rebuiltQueries = this.rebuiltQueries.get(firestore) ?? new Map<QueryEntry, Query | undefined>();
    this.rebuiltQueries.set(firestore, rebuiltQueries);
    if (!rebuiltQueries.has(entry)) {
      let rebuilt: Query | undefined;
      try {
        rebuilt = querySnapshotFromJSON(firestore, entry.packaged).query;
      } catch (error) {
        // Counted as asked for, so the serving window's close does not report it a second time.
        this.asked.add(entry);

        transferNote(`could not rebuild a query's TransferState entry, ignoring it: ${String(error)}`);
      }
      rebuiltQueries.set(entry, rebuilt);
    }
    return rebuiltQueries.get(entry);
  }

  /** Ends the serving window at the first stable report after bootstrap, whether or not a read asked for an entry. */
  applicationBootstrapped(): void {
    // Only bootstrap starts this, never a read. A read made before bootstrap finds the application stable, with nothing pending yet.
    if (!this.isServer) {
      this.armWindow();
    }
  }

  /** Every read of a document or a query through one Firestore instance waits on the same load, so that cache receives it once. */
  private loadOnce(firestore: Firestore, key: string | QueryEntry, described: string, startLoad: () => Promise<void>): Promise<void> {
    const loads = this.loads.get(firestore) ?? new Map<string | QueryEntry, Promise<void>>();
    this.loads.set(firestore, loads);
    let load = loads.get(key);
    if (load === undefined) {
      load = this.ngZone
        .runOutsideAngular(startLoad)
        .catch(error => transferNote(`could not load the TransferState entry for ${described} into the local cache, listening normally: ${String(error)}`));
      loads.set(key, load);
    }
    return load;
  }

  /** A persistent cache keeps a record of every packaged result it loads, so a result it already holds is not loaded again. */
  private loadQueryUnlessCached<T>(query: Query<T>, snapshot: QuerySnapshot<T>, packaged: PackagedQuery): Promise<void> {
    const alreadyCached = getDocsFromCache(query).then(cached => sameDocuments(cached, snapshot), () => false);

    return alreadyCached.then(cached => (cached ? undefined : loadPackagedQuery(query.firestore, packaged)));
  }

  /** A persistent cache keeps a record of every packaged document it loads, so a version it already holds is not loaded again. */
  private loadUnlessCached<T>(snapshot: DocumentSnapshot<T>, packaged: PackagedDocument): Promise<void> {
    // getDocFromCache rejects when the cache has no copy of the document.
    const alreadyCached = getDocFromCache(snapshot.ref).then(cached => snapshotEqual(cached, snapshot), () => false);

    return alreadyCached.then(cached => (cached ? undefined : loadPackagedDocument(snapshot.ref.firestore, packaged)));
  }

  /**
   * Saves one snapshot as its document's TransferState entry, in place of any earlier one. A snapshot that
   * cannot be packaged removes the entry.
   */
  private saveDocument<T>(snapshot: DocumentSnapshot<T>): void {
    const path = snapshot.ref.path;
    const identity = firestoreIdentity(snapshot.ref.firestore);
    if (!identity) {
      transferNote(`not transferring ${path}: the Firestore instance did not report its project and database ids`);
      return;
    }
    const id = documentEntryId(identity.projectId, identity.databaseId, path);
    const outcome = packageDocument(snapshot);
    if ('refused' in outcome) {
      // The caller still receives this snapshot, so an entry holding an earlier one would disagree with the HTML.
      this.forgetDocument(snapshot);

      transferNote(`not transferring ${path}: ${outcome.refused}`);
      return;
    }
    this.storeForSaving().documents[id] = {
      path,
      projectId: identity.projectId,
      databaseId: identity.databaseId,
      createdAt: Date.now(),
      packaged: outcome.packaged,
    };
    this.notePayload(path, outcome.packaged?.bundle.length ?? 0);
  }

  /**
   * Saves one query result as its query's TransferState entry, in place of any earlier one. A
   * result that cannot be packaged removes the entry.
   */
  private saveQuery<T>(snapshot: QuerySnapshot<T>): void {
    const query = withoutConverter(snapshot.query);
    const described = describeQuery(snapshot.query);
    const identity = firestoreIdentity(query.firestore);
    if (!identity) {
      transferNote(`not transferring ${described}: the Firestore instance did not report its project and database ids`);
      return;
    }

    // Two reads of one query on a page share one entry, as two reads of one document do.
    const saved = this.savedQueries.findIndex(earlier => queryEqual(earlier, query));

    const outcome = packageQuery(snapshot);
    if ('refused' in outcome) {
      // The caller still receives this result, so an entry holding an earlier one would disagree with the HTML.
      this.forgetQuery(snapshot);

      transferNote(`not transferring ${described}: ${outcome.refused}`);
      return;
    }
    const entry: QueryEntry = {
      projectId: identity.projectId,
      databaseId: identity.databaseId,
      createdAt: Date.now(),
      fromCache: snapshot.metadata.fromCache,
      packaged: outcome.packaged,
    };
    const queries = this.storeForSaving().queries;
    if (saved >= 0) {
      queries[saved] = entry;
    } else {
      this.savedQueries.push(query);
      queries.push(entry);
    }
    this.notePayload(described, outcome.packaged.bundle.length);
  }

  /** Server side. Removes the entry a document's earlier snapshot left. */
  private forgetDocument<T>(snapshot: DocumentSnapshot<T>): void {
    const identity = firestoreIdentity(snapshot.ref.firestore);
    if (identity && this.store) {
      delete this.store.documents[documentEntryId(identity.projectId, identity.databaseId, snapshot.ref.path)];
    }
  }

  /** Server side. Removes the entry a query's earlier result left. */
  private forgetQuery<T>(snapshot: QuerySnapshot<T>): void {
    const query = withoutConverter(snapshot.query);
    const saved = this.savedQueries.findIndex(earlier => queryEqual(earlier, query));

    // The two lists are matched by index, so an entry leaves both.
    if (saved >= 0) {
      this.savedQueries.splice(saved, 1);
      this.store?.queries.splice(saved, 1);
    }
  }

  /** Server side. The page's store, created with the first saved entry so a page that transfers nothing carries none. */
  private storeForSaving(): TransferStore {
    if (!this.store) {
      this.store = emptyStore();
      this.transferState.set(TRANSFER_STATE_KEY, this.store);
    }
    return this.store;
  }

  /** Tells the developer when one entry adds a large amount of text to the page. */
  private notePayload(described: string, characters: number): void {
    if (characters > PAYLOAD_NOTE_CHARACTERS) {
      transferNote(`the TransferState entry for ${described} holds a bundle of ${characters} characters`);
    }
  }

  /** Server side. Starts watching, once, for the application's first stable report, after which nothing more is saved or delivered. */
  private watchForStable(): void {
    if (this.stableWatched) {
      return;
    }
    this.stableWatched = true;
    this.applicationRef.isStable.pipe(first(stable => stable)).subscribe(() => {
      this.applicationWasStable = true;
    });
  }

  /** Browser side. Arranges, once, for the serving window to close at the application's next stable report. */
  private armWindow(): void {
    if (this.windowArmed) {
      return;
    }
    this.windowArmed = true;
    this.applicationRef.whenStable().then(() => this.closeWindow());
  }

  /** Ends the serving window. Notes the entries no read asked for, then discards every entry. */
  private closeWindow(): void {
    this.windowOpen = false;
    const leftoverPaths = Object.entries(this.store?.documents ?? {}).filter(([id]) => !this.asked.has(id)).map(([, entry]) => entry.path);
    const leftoverQueries = (this.store?.queries ?? []).filter(entry => !this.asked.has(entry)).length;
    const leftover = leftoverPaths.length + leftoverQueries;
    if (leftover > 0) {
      // A query's entry has no path to show.
      const named = leftoverQueries > 0 ? [...leftoverPaths, `query results (${leftoverQueries})`] : leftoverPaths;

      transferNote(`${leftover} TransferState entries were never consumed: ${named.join(', ')}. The read did not run before the application stabilized, ran outside an injection context, or built a query with other values than the server's`);
    }
    this.store = undefined;
    this.asked.clear();
    this.loads = new WeakMap();
    this.rebuiltQueries = new WeakMap();
  }
}

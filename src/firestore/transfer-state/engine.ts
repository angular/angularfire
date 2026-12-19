/**
 * @fileoverview The engine behind the Firestore transfer state, one instance per application.
 *
 * On the server it saves every snapshot a TransferState read delivers as that document's TransferState entry
 * in Angular's `TransferState`, until the application first reports stable, which is when Angular
 * turns the page into HTML.
 *
 * In the browser it takes the TransferState entries out of `TransferState` at startup and serves them to
 * the reads that ask, until the application first reports stable after it has bootstrapped. The
 * comments below call that period the serving window. It also loads each served document into the
 * local Firestore cache, so the live listener starts from it.
 */

import { isPlatformServer } from '@angular/common';
import { ApplicationRef, Injectable, NgZone, PLATFORM_ID, TransferState, inject } from '@angular/core';
import { DocumentReference, DocumentSnapshot, Firestore, getDocFromCache, snapshotEqual } from 'firebase/firestore';
import { Observable } from 'rxjs';
import { filter, first, tap } from 'rxjs/operators';
import { PackagedDocument, TRANSFER_FORMAT_VERSION, TRANSFER_STATE_KEY, TransferStore, documentEntryId, emptyStore } from './entry';
import { firestoreIdentity } from './identity';
import { transferNote } from './note';
import { loadPackagedDocument, packageDocument, rebuildDocument } from './packaging';
import { FIRESTORE_TRANSFER_STATE_OPTIONS, FirestoreTransferStateEngine, TransferredDocument } from './token';

const PAYLOAD_NOTE_CHARACTERS = 100_000;

@Injectable()
export class ɵFirestoreTransferStateEngine implements FirestoreTransferStateEngine {
  readonly isServer = isPlatformServer(inject(PLATFORM_ID));
  readonly transfersByDefault: boolean;

  private readonly transferState = inject(TransferState);
  private readonly ngZone = inject(NgZone);
  private readonly applicationRef = inject(ApplicationRef);
  private readonly maxAge: number;
  private readonly asked = new Set<string>();
  private loads = new WeakMap<Firestore, Map<string, Promise<void>>>();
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

    // The server has nothing to read. It creates its store when it saves the first document.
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
    return new Observable<DocumentSnapshot<T>>(subscriber => {
      // The server serializes the page right after the first stable report, so a later snapshot could reach the TransferState entry and not the HTML.
      const untilStable = filter<DocumentSnapshot<T>>(() => !this.applicationWasStable);

      const subscription = live.pipe(untilStable, tap(snapshot => this.saveDocument(snapshot))).subscribe(subscriber);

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
    return { snapshot, cached: this.loadOnce(id, snapshot, packaged), repeats: live => snapshotEqual(live, snapshot) };
  }

  /** Ends the serving window at the first stable report after bootstrap, whether or not a read asked for an entry. */
  applicationBootstrapped(): void {
    // Only bootstrap starts this, never a read. A read made before bootstrap finds the application stable, with nothing pending yet.
    if (!this.isServer) {
      this.armWindow();
    }
  }

  /** Every read of a document through one Firestore instance waits on the same load, so that cache receives it once. */
  private loadOnce<T>(id: string, snapshot: DocumentSnapshot<T>, packaged: PackagedDocument): Promise<void> {
    const ref = snapshot.ref;
    const loads = this.loads.get(ref.firestore) ?? new Map<string, Promise<void>>();
    this.loads.set(ref.firestore, loads);
    let load = loads.get(id);
    if (load === undefined) {
      load = this.ngZone
        .runOutsideAngular(() => this.loadUnlessCached(snapshot, packaged))
        .catch(error => transferNote(`could not load the TransferState entry for ${ref.path} into the local cache, listening normally: ${String(error)}`));
      loads.set(id, load);
    }
    return load;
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
      if (this.store) {
        delete this.store.documents[id];
      }

      transferNote(`not transferring ${path}: ${outcome.refused}`);
      return;
    }

    // Created with the first saved document so a page that transfers nothing carries no entry.
    if (!this.store) {
      this.store = emptyStore();
      this.transferState.set(TRANSFER_STATE_KEY, this.store);
    }

    this.store.documents[id] = {
      path,
      projectId: identity.projectId,
      databaseId: identity.databaseId,
      createdAt: Date.now(),
      packaged: outcome.packaged,
    };
    const characters = outcome.packaged?.bundle.length ?? 0;
    if (characters > PAYLOAD_NOTE_CHARACTERS) {
      transferNote(`the TransferState entry for ${path} holds a bundle of ${characters} characters`);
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
    const leftover = Object.entries(this.store?.documents ?? {}).filter(([id]) => !this.asked.has(id));
    if (leftover.length > 0) {
      const paths = leftover.map(([, entry]) => entry.path).join(', ');
      transferNote(`${leftover.length} TransferState entries were never consumed: ${paths}. The read did not run before the application stabilized, or ran outside an injection context`);
    }
    this.store = undefined;
    this.asked.clear();
    this.loads = new WeakMap();
  }
}

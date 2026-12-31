/**
 * @fileoverview `provideFirestoreTransferState()`, the one call an application makes to turn the
 * Firestore transfer state on. It registers the engine and its options, and tells the engine when
 * the application has bootstrapped.
 */

import { APP_BOOTSTRAP_LISTENER, EnvironmentProviders, inject, makeEnvironmentProviders } from '@angular/core';
import { ɵFirestoreTransferStateEngine } from './engine';
import { FIRESTORE_TRANSFER_STATE, FIRESTORE_TRANSFER_STATE_OPTIONS, FirestoreTransferStateOptions } from './token';

/**
 * Turns on the Firestore transfer state: a document the server read with `docData`, or a query
 * result it read with `collectionData`, is written into the page, and the browser's read of it
 * starts from that copy. Add it once, to the application's root providers.
 *
 * @param options With `transferState: true`, every `docData` and `collectionData` read is
 * transferred unless the read passes `transferState: false`. Without it, only a read that passes
 * `transferState: true` is.
 */
export function provideFirestoreTransferState(options: FirestoreTransferStateOptions = {}): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: FIRESTORE_TRANSFER_STATE_OPTIONS, useValue: options },
    ɵFirestoreTransferStateEngine,
    { provide: FIRESTORE_TRANSFER_STATE, useExisting: ɵFirestoreTransferStateEngine },
    {
      provide: APP_BOOTSTRAP_LISTENER,
      multi: true,
      useFactory: () => {
        const engine = inject(ɵFirestoreTransferStateEngine);
        return () => engine.applicationBootstrapped();
      },
    },
  ]);
}

/**
 * @fileoverview Decides, for one call of a reading function, whether it is a TransferState read.
 * A reading function asks here before it chooses between an ordinary read and a TransferState
 * read. This file depends on the engine's token only, so an application that never calls
 * `provideFirestoreTransferState()` does not bundle the engine.
 */

import { Injector, inject } from '@angular/core';
import { transferNote } from './note';
import { FIRESTORE_TRANSFER_STATE, FirestoreTransferStateEngine } from './token';

/** The caller's injector, or undefined when the reading function is called outside an injection context. */
function callerInjector(): Injector | undefined {
  try {
    return inject(Injector);
  } catch {
    return undefined;
  }
}

/**
 * The engine when this call is a TransferState read: one that passes `transferState: true`, or any
 * read in automatic mode that does not pass `false`. Must be called synchronously by the reading
 * function, because that is where the caller's injection context is.
 *
 * @param transferState The read's own option.
 * @param described How a development-mode note refers to what is read, a document path for example.
 * @param functionName The reading function, for the same note.
 * @returns undefined for an ordinary read, which the reading function hands to rxfire unchanged.
 */
export function engineForRead(
  transferState: boolean | undefined,
  described: string,
  functionName: string,
): FirestoreTransferStateEngine | undefined {
  const injector = callerInjector();
  const engine = injector?.get(FIRESTORE_TRANSFER_STATE, null);
  if (!engine) {
    if (transferState) {
      const reason = injector
        ? 'provideFirestoreTransferState() is not among the application\'s providers'
        : `${functionName} was called outside an injection context`;
      transferNote(`not transferring ${described}: ${reason}`);
    }
    return undefined;
  }
  return (transferState ?? engine.transfersByDefault) ? engine : undefined;
}

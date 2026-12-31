/**
 * @fileoverview The console note the transfer state prints in development mode. A read that is not
 * transferred stays an ordinary live read and nothing fails, so the note is the only place a
 * developer learns why.
 */

import { isDevMode } from '@angular/core';
import { CollectionReference, Query } from 'firebase/firestore';

/** Tells the developer, in development mode only, why a read was not transferred or a TransferState entry was not used. */
export function transferNote(message: string): void {
  if (isDevMode()) {
    console.warn(`@angular/fire/firestore transferState: ${message}`);
  }
}

/** How a note refers to a query. Only a whole collection has a path to show. */
export function describeQuery(query: Query<unknown>): string {
  return query instanceof CollectionReference ? `the collection ${query.path}` : 'a query';
}

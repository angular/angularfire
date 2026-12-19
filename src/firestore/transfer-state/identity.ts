/**
 * @fileoverview Reads the project id and the database id of a Firestore instance. Together with a
 * document's path they identify its TransferState entry, so a TransferState entry written for one project or
 * database is never handed to a read of another.
 */

import { Firestore } from 'firebase/firestore';

export interface FirestoreIdentity {
  projectId: string;
  databaseId: string;
}

/** Reads the ids from the instance's own JSON form, the one public place both live. */
export function firestoreIdentity(firestore: Firestore): FirestoreIdentity | undefined {
  const json: object = firestore.toJSON();
  if (!('databaseId' in json) || typeof json.databaseId !== 'object' || json.databaseId === null) {
    return undefined;
  }
  const databaseId: object = json.databaseId;
  if (!('projectId' in databaseId) || !('database' in databaseId)) {
    return undefined;
  }
  const { projectId, database } = databaseId;
  if (typeof projectId !== 'string' || typeof database !== 'string') {
    return undefined;
  }
  return { projectId, databaseId: database };
}

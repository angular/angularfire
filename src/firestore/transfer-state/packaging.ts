/**
 * @fileoverview Turns a document snapshot into the JSON form a TransferState entry carries, and back. The
 * server packages a snapshot with the SDK's `toJSON()`. The browser rebuilds a snapshot from that
 * form for the caller's own reference, and loads the same form into the local Firestore cache.
 */

import {
  DocumentReference, DocumentSnapshot, Firestore, FirestoreDataConverter,
  documentSnapshotFromJSON, loadBundle,
} from 'firebase/firestore';
import { PackagedDocument, asPackagedDocument } from './entry';

export type PackagingOutcome = { packaged: PackagedDocument | null } | { refused: string };

// eslint-disable-next-line no-control-regex -- the range lists every character up to the tilde in order to match the rest
const NOT_ASCII = /[^\x00-\x7e]/g;

/** The index just past the JSON object that opens at `start`, or -1 when it never closes. */
function endOfJsonObject(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index++) {
    const character = text[index];
    if (inString) {
      if (character === '\\') {
        index++;
      } else if (character === '"') {
        inString = false;
      }
    } else if (character === '"') {
      inString = true;
    } else if (character === '{') {
      depth++;
    } else if (character === '}') {
      depth--;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return -1;
}

/** A bundle is a run of JSON objects, each behind its own length. This writes every one of them in ASCII. */
export function asciiBundle(bundle: string): string {
  // Some firebase releases write a length in bytes and read it in characters when rebuilding a snapshot. The two agree only for ASCII.
  if (bundle.search(NOT_ASCII) < 0) {
    return bundle;
  }

  let rewritten = '';
  let position = 0;
  while (position < bundle.length) {
    const start = bundle.indexOf('{', position);
    const end = start < 0 ? -1 : endOfJsonObject(bundle, start);
    if (end < 0) {
      return bundle;
    }
    const element = bundle.slice(start, end)
      .replace(NOT_ASCII, character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
    rewritten += `${element.length}${element}`;
    position = end;
  }
  return rewritten;
}

/** The server side: a snapshot becomes a TransferState entry's payload, or a reason not to store one. */
export function packageDocument<T>(snapshot: DocumentSnapshot<T>): PackagingOutcome {
  if (!snapshot.exists()) {
    return { packaged: null };
  }
  let json: object;
  try {
    json = snapshot.toJSON();
  } catch (error) {
    return { refused: `serializing threw: ${String(error)}` };
  }
  const packaged = asPackagedDocument(json);
  if (!packaged) {
    return { refused: 'the server resolved a Firestore build that cannot serialize snapshots, only the Node build can' };
  }
  return { packaged: { ...packaged, bundle: asciiBundle(packaged.bundle) } };
}

/** Calls the SDK's `documentSnapshotFromJSON` with or without a converter, which are two separate overloads there. */
function fromJSON<T>(firestore: Firestore, json: object, converter: FirestoreDataConverter<T> | null): DocumentSnapshot<T>;
function fromJSON(firestore: Firestore, json: object, converter: FirestoreDataConverter<any> | null): DocumentSnapshot<any> {
  return converter ? documentSnapshotFromJSON(firestore, json, converter) : documentSnapshotFromJSON(firestore, json);
}

/** The browser side: a genuine snapshot for the caller's own reference, converter re-applied. Throws on a bad payload. */
export function rebuildDocument<T>(ref: DocumentReference<T>, packaged: PackagedDocument): DocumentSnapshot<T> {
  return fromJSON(ref.firestore, packaged, ref.converter);
}

/**
 * Loads a packaged document into a Firestore instance's local cache, so a listener attached
 * afterwards starts from it. Rejects when the load fails. The call itself never throws.
 */
export function loadPackagedDocument(firestore: Firestore, packaged: PackagedDocument): Promise<void> {
  return Promise.resolve().then(() => loadBundle(firestore, packaged.bundle)).then(() => undefined);
}

/**
 * @fileoverview Turns a document snapshot or a query snapshot into the JSON form a TransferState
 * entry carries, and back. The server packages a snapshot with the SDK's `toJSON()`. The browser
 * rebuilds a snapshot from that form for the caller's own reference or query, and loads the same
 * form into the local Firestore cache.
 */

import {
  DocumentReference, DocumentSnapshot, Firestore, FirestoreDataConverter, Query, QuerySnapshot,
  documentSnapshotFromJSON, loadBundle, queryEqual, querySnapshotFromJSON, snapshotEqual,
} from 'firebase/firestore';
import { PackagedDocument, PackagedQuery, asPackagedDocument, asPackagedQuery } from './entry';

export type PackagingOutcome = { packaged: PackagedDocument | null } | { refused: string };

export type QueryPackagingOutcome = { packaged: PackagedQuery } | { refused: string };

const NOT_THE_NODE_BUILD = 'the server resolved a Firestore build that cannot serialize snapshots, only the Node build can';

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
    return { refused: NOT_THE_NODE_BUILD };
  }
  return { packaged: { ...packaged, bundle: asciiBundle(packaged.bundle) } };
}

/**
 * The server side: a query result becomes a TransferState entry's payload, or a reason not to
 * store one. A query is stored only when the query rebuilt from its own serialized form equals it.
 */
export function packageQuery<T>(snapshot: QuerySnapshot<T>): QueryPackagingOutcome {
  let json: object;
  try {
    json = snapshot.toJSON();
  } catch (error) {
    return { refused: `serializing threw: ${String(error)}` };
  }
  const serialized = asPackagedQuery(json);
  if (!serialized) {
    return { refused: NOT_THE_NODE_BUILD };
  }
  const bundle = withDatesAsText(serialized.bundle);
  const packaged = { ...serialized, bundle: asciiBundle(bundle) };

  // The serialized form drops a subcollection's parent path and the direction of limitToLast(), so the query in it can be a different query.
  const held = holdsItsQuery(snapshot, packaged);

  if (held === true) {
    return { packaged };
  }
  if (held !== false) {
    return { refused: `rebuilding the serialized query threw: ${held.threw}` };
  }

  // Must pass the same check as the form above. That is what keeps a repair from storing some other query.
  const repaired = withParentOfFirstDocument(snapshot, { ...serialized, bundle });

  if (repaired && holdsItsQuery(snapshot, repaired) === true) {
    return { packaged: repaired };
  }
  return { refused: 'its serialized form holds a different query. limitToLast(), an and() of plain where() filters and a subcollection query with an empty result are among the queries not transferred' };
}

/** Whether the query rebuilt from a packaged form equals the query its result came from. */
function holdsItsQuery<T>(snapshot: QuerySnapshot<T>, packaged: PackagedQuery): boolean | { threw: string } {
  try {
    return queryEqual(withoutConverter(snapshot.query), querySnapshotFromJSON(snapshot.query.firestore, packaged).query);
  } catch (error) {
    return { threw: String(error) };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

type BundledQuery = Record<string, unknown>;

/** A named query's bundle element with its query rewritten. undefined when the element holds no query, or `rewrite` returns none. */
function withBundledQuery(namedQueryElement: string, rewrite: (bundledQuery: BundledQuery) => BundledQuery | undefined): string | undefined {
  const element: unknown = JSON.parse(namedQueryElement);
  if (!isRecord(element) || !isRecord(element.namedQuery) || !isRecord(element.namedQuery.bundledQuery)) {
    return undefined;
  }
  const bundledQuery = rewrite(element.namedQuery.bundledQuery);
  return bundledQuery && JSON.stringify({ ...element, namedQuery: { ...element.namedQuery, bundledQuery } });
}

/**
 * A bundle with the query in its named query element rewritten. Every other element keeps the text
 * and the length the SDK wrote.
 *
 * @returns undefined when nothing was rewritten.
 */
function withRewrittenQuery(bundle: string, rewrite: (bundledQuery: BundledQuery) => BundledQuery | undefined): string | undefined {
  let rewritten = '';
  let changed = false;
  let position = 0;
  while (position < bundle.length) {
    const start = bundle.indexOf('{', position);
    const end = start < 0 ? -1 : endOfJsonObject(bundle, start);
    if (end < 0) {
      return undefined;
    }
    const element = bundle.slice(start, end);
    const replacement = element.startsWith('{"namedQuery"') ? withBundledQuery(element, rewrite) : undefined;

    // asciiBundle leaves an all-ASCII bundle untouched, so a rewritten element needs its new length here.
    rewritten += replacement ? `${replacement.length}${replacement}` : bundle.slice(position, end);

    changed ||= replacement !== undefined;
    position = end;
  }
  return changed ? rewritten : undefined;
}

/** A date as Firestore's JSON protocol writes it: RFC 3339 with nine digits of nanoseconds. */
function dateAsText(seconds: number, nanoseconds: number): string {
  const toTheSecond = new Date(seconds * 1000).toISOString().replace('.000Z', '');
  return `${toTheSecond}.${String(nanoseconds).padStart(9, '0')}Z`;
}

/** A value of a serialized query with every date in it written as text. */
function datesAsText(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(datesAsText);
  }
  if (!isRecord(value)) {
    return value;
  }
  if (isRecord(value.timestampValue)) {
    return { ...value, timestampValue: dateAsText(Number(value.timestampValue.seconds), Number(value.timestampValue.nanos ?? 0)) };
  }
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, datesAsText(inner)]));
}

/**
 * A bundle whose query holds its dates as text. The Node build writes a date in a filter or a
 * cursor as an object of seconds and nanoseconds. A browser that loads the bundle sends the stored
 * query to the backend as it is, and the backend's JSON protocol takes a date as text.
 */
export function withDatesAsText(bundle: string): string {
  if (!bundle.includes('"timestampValue":{')) {
    return bundle;
  }
  const rewrite = (bundledQuery: BundledQuery) => {
    const rewritten = datesAsText(bundledQuery);
    return isRecord(rewritten) ? rewritten : undefined;
  };
  return withRewrittenQuery(bundle, rewrite) ?? bundle;
}

/**
 * The packaged form of a subcollection query's result with the query's parent path written into
 * it. The SDK writes the database root as every query's parent, so the query of `users/ada/notes`
 * comes out as the query of a top-level `notes` collection. The documents keep their full paths,
 * and the first one supplies the parent.
 *
 * @returns undefined when no document sits in a subcollection, which includes an empty result.
 */
function withParentOfFirstDocument<T>(snapshot: QuerySnapshot<T>, serialized: PackagedQuery): PackagedQuery | undefined {
  const parentPath = snapshot.empty ? undefined : snapshot.docs[0].ref.parent.parent?.path;
  if (!parentPath) {
    return undefined;
  }
  const withParent = (bundledQuery: BundledQuery) =>
    (typeof bundledQuery.parent === 'string' ? { ...bundledQuery, parent: `${bundledQuery.parent}/${parentPath}` } : undefined);
  const repaired = withRewrittenQuery(serialized.bundle, withParent);
  return repaired === undefined ? undefined : { ...serialized, bundle: asciiBundle(repaired) };
}

/** Two reads of one query that differ only in their converter share one TransferState entry, so queries are compared without it. */
export function withoutConverter<T>(query: Query<T>): Query {
  return query.withConverter(null);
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

/** Calls the SDK's `querySnapshotFromJSON` with or without a converter, which are two separate overloads there. */
function queryFromJSON<T>(firestore: Firestore, json: object, converter: FirestoreDataConverter<T> | null): QuerySnapshot<T>;
function queryFromJSON(firestore: Firestore, json: object, converter: FirestoreDataConverter<any> | null): QuerySnapshot<any> {
  return converter ? querySnapshotFromJSON(firestore, json, converter) : querySnapshotFromJSON(firestore, json);
}

/** The browser side: a genuine query snapshot for the caller's own query, converter re-applied. Throws on a bad payload. */
export function rebuildQuery<T>(query: Query<T>, packaged: PackagedQuery): QuerySnapshot<T> {
  return queryFromJSON(query.firestore, packaged, query.converter);
}

/**
 * Whether two results of one query hold the same documents, at the same versions, in the same
 * order. `snapshotEqual` on the two query snapshots cannot answer this: it also compares their
 * metadata, and a rebuilt result never reports the cache as its source while a live one can.
 */
export function sameDocuments<T>(left: QuerySnapshot<T>, right: QuerySnapshot<T>): boolean {
  // QuerySnapshot.docs builds a new array at every read, so it is read once.
  const rightDocuments = right.docs;

  return left.size === right.size && left.docs.every((document, index) => snapshotEqual(document, rightDocuments[index]));
}

/**
 * Loads a packaged document into a Firestore instance's local cache, so a listener attached
 * afterwards starts from it. Rejects when the load fails. The call itself never throws.
 */
export function loadPackagedDocument(firestore: Firestore, packaged: PackagedDocument): Promise<void> {
  return Promise.resolve().then(() => loadBundle(firestore, packaged.bundle)).then(() => undefined);
}

/**
 * Loads a packaged query result into a Firestore instance's local cache, with the time the server
 * read it, so a listener attached to the same query afterwards asks the backend only for what
 * changed since. Rejects when the load fails. The call itself never throws.
 */
export function loadPackagedQuery(firestore: Firestore, packaged: PackagedQuery): Promise<void> {
  return Promise.resolve().then(() => loadBundle(firestore, packaged.bundle)).then(() => undefined);
}

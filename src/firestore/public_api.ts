export { Firestore, FirestoreInstances, firestoreInstance$ } from './firestore';
export { provideFirestore, FirestoreModule } from './firestore.module';
export * from './rxfire';
export * from './firebase';
export { CollectionDataOptions, collectionData } from './transfer-state/collection-data';
export { DocDataOptions, docData } from './transfer-state/doc-data';
export { provideFirestoreTransferState } from './transfer-state/provider';
export {
  FIRESTORE_TRANSFER_STATE, FirestoreTransferStateEngine, FirestoreTransferStateOptions, TransferredDocument, TransferredQuery,
} from './transfer-state/token';
export { ɵFirestoreTransferStateEngine } from './transfer-state/engine';

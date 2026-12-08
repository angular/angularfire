export const COMMON_CONFIG = {
    apiKey: 'demo-api-key',
    authDomain: 'demo-123.firebaseapp.com',
    databaseURL: 'https://demo-123.firebaseio.com',
    projectId: 'demo-123',
    storageBucket: 'demo-123.appspot.com',
    messagingSenderId: '000000000000',
    appId: '1:000000000000:web:0000000000000001',
    databaseName: 'demo-123',
    measurementId: 'G-0000000001'
};

export const COMMON_CONFIG_TOO = {
    apiKey: 'demo-api-key',
    authDomain: 'demo-123.firebaseapp.com',
    databaseURL: 'https://demo-123.firebaseio.com',
    projectId: 'demo-123',
    storageBucket: 'demo-123.appspot.com',
    messagingSenderId: '000000000000',
    appId: '1:000000000000:web:0000000000000002',
    databaseName: 'demo-123',
    measurementId: 'G-0000000002'
};

declare global {
  interface Window {
    __karma__ : {
        config: {
            args: any[]
        }
    };
  }
}

export const firestoreEmulatorPort: number = window.__karma__.config.args.find((it) => it[0] === "FIRESTORE_EMULATOR_PORT")[1];
export const storageEmulatorPort: number = window.__karma__.config.args.find((it) => it[0] === "STORAGE_EMULATOR_PORT")[1];
export const authEmulatorPort: number = window.__karma__.config.args.find((it) => it[0] === "AUTH_EMULATOR_PORT")[1];
export const databaseEmulatorPort: number = window.__karma__.config.args.find((it) => it[0] === "DATABASE_EMULATOR_PORT")[1];
export const functionsEmulatorPort: number = window.__karma__.config.args.find((it) => it[0] === "FUNCTIONS_EMULATOR_PORT")[1];

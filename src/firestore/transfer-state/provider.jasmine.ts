/**
 * @fileoverview Node specs for `provideFirestoreTransferState()`: what it registers, which mode it
 * turns on, and that the engine stops serving TransferState entries after the application's bootstrap even
 * when no read asked for one.
 */

import { APP_BOOTSTRAP_LISTENER, ApplicationRef, PLATFORM_ID, TransferState } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TRANSFER_FORMAT_VERSION, TRANSFER_STATE_KEY } from './entry';
import { provideFirestoreTransferState } from './provider';
import { FIRESTORE_TRANSFER_STATE } from './token';

describe('provideFirestoreTransferState', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('provides the engine under the public token, per-read opt-in by default', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM_ID, useValue: 'browser' }, { provide: TransferState, useValue: new TransferState() }, provideFirestoreTransferState()],
    });
    const engine = TestBed.inject(FIRESTORE_TRANSFER_STATE);
    expect(engine.isServer).toBe(false);
    expect(engine.transfersByDefault).toBe(false);
  });

  it('switches on automatic mode', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: TransferState, useValue: new TransferState() }, provideFirestoreTransferState({ transferState: true })],
    });
    expect(TestBed.inject(FIRESTORE_TRANSFER_STATE).transfersByDefault).toBe(true);
  });

  it('ends the serving window at the first stable report after bootstrap, even when no read asked for an entry', async () => {
    const state = new TransferState();
    state.set(TRANSFER_STATE_KEY, {
      version: TRANSFER_FORMAT_VERSION,
      documents: { 'p|(default)|a/b': { path: 'a/b', projectId: 'p', databaseId: '(default)', createdAt: Date.now(), packaged: null } },
      queries: [],
    });
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM_ID, useValue: 'browser' }, { provide: TransferState, useValue: state }, provideFirestoreTransferState()],
    });
    const warn = spyOn(console, 'warn');
    // Angular calls these once the root component is bootstrapped.
    for (const listener of TestBed.inject(APP_BOOTSTRAP_LISTENER, [])) {
      Reflect.apply(listener, undefined, []);
    }

    await TestBed.inject(ApplicationRef).whenStable();
    expect(warn.calls.allArgs().some(([message]) => String(message).includes('never consumed') && String(message).includes('a/b'))).toBe(true);
  });

  it('is absent without the provider', () => {
    TestBed.configureTestingModule({ providers: [] });
    expect(TestBed.inject(FIRESTORE_TRANSFER_STATE, null)).toBeNull();
  });
});

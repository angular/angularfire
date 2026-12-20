import { provideLocationMocks } from '@angular/common/testing';
import { EnvironmentInjector, PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  Analytics,
  ScreenTrackingService,
  UserTrackingService,
  getAnalytics,
  provideAnalytics,
} from '@angular/fire/analytics';
import { FirebaseApp, getApp, initializeApp, provideFirebaseApp } from '@angular/fire/app';
import { Auth } from '@angular/fire/auth';
import { provideRouter } from '@angular/router';
import { isSupported } from 'firebase/analytics';
import { COMMON_CONFIG_TOO } from '../test-config';
import { rando } from '../utils';

const flushAsync = async () => {
  await isSupported();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
};

const createMockAnalytics = (appName: string) => ({ app: getApp(appName) } as unknown as Analytics);

describe('Analytics', () => {
  let app: FirebaseApp;
  let analytics: Analytics;
  let providedAnalytics: Analytics;
  let appName: string;

  describe('single injection', () => {

    beforeEach(() => {
        appName = rando();
        TestBed.configureTestingModule({
            providers: [
                provideFirebaseApp(() => initializeApp(COMMON_CONFIG_TOO, appName)),
                provideAnalytics(() => {
                    providedAnalytics = getAnalytics(getApp(appName));
                    return providedAnalytics;
                }),
            ],
        });
        app = TestBed.inject(FirebaseApp);
        analytics = TestBed.inject(Analytics);
    });

    it('should be injectable', () => {
        expect(providedAnalytics).toBeTruthy();
        expect(analytics).toEqual(providedAnalytics);
        expect(analytics.app).toEqual(app);
    });

  });

  describe('tracking services initialization', () => {

    it('keeps provideAnalytics lazy when no tracking services are provided', async () => {
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => createMockAnalytics(appName));
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          provideFirebaseApp(() => initializeApp(COMMON_CONFIG_TOO, appName)),
          provideAnalytics(factory),
        ],
      });

      TestBed.inject(EnvironmentInjector);
      await flushAsync();
      expect(factory).not.toHaveBeenCalled();

      TestBed.inject(Analytics);
      expect(factory).toHaveBeenCalledTimes(1);
    });

    it('eagerly initializes ScreenTrackingService with provideAnalytics without warnings', async () => {
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => createMockAnalytics(appName));
      const warnSpy = spyOn(console, 'warn');
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          provideLocationMocks(),
          provideFirebaseApp(() => initializeApp(COMMON_CONFIG_TOO, appName)),
          provideAnalytics(factory),
          ScreenTrackingService,
        ],
      });

      TestBed.inject(EnvironmentInjector);
      await flushAsync();

      expect(factory).toHaveBeenCalledTimes(1);
      expect(warnSpy.calls.allArgs().some(args => String(args[0]).includes('outside of an Injection context'))).toBeFalse();
    });

    it('eagerly initializes UserTrackingService with provideAnalytics and subscribes to Auth without warnings', async () => {
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => createMockAnalytics(appName));
      const warnSpy = spyOn(console, 'warn');
      const mockAuth = {
        onAuthStateChanged: jasmine.createSpy('onAuthStateChanged').and.callFake((next: (user: { uid: string } | null) => void) => {
          next({ uid: 'test-uid' });
          return () => undefined;
        }),
      };
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          provideFirebaseApp(() => initializeApp(COMMON_CONFIG_TOO, appName)),
          { provide: Auth, useValue: mockAuth },
          provideAnalytics(factory),
          UserTrackingService,
        ],
      });

      TestBed.inject(EnvironmentInjector);
      await flushAsync();

      expect(factory).toHaveBeenCalledTimes(1);
      expect(mockAuth.onAuthStateChanged).toHaveBeenCalledTimes(1);
      await expectAsync(TestBed.inject(UserTrackingService).initialized).toBeResolved();
      expect(warnSpy.calls.allArgs().some(args => String(args[0]).includes('outside of an Injection context'))).toBeFalse();
    });

    it('does not initialize analytics or subscribe to Auth on the server', async () => {
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => createMockAnalytics(appName));
      const mockAuth = {
        onAuthStateChanged: jasmine.createSpy('onAuthStateChanged').and.returnValue(() => undefined),
      };
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM_ID, useValue: 'server' },
          provideRouter([]),
          provideLocationMocks(),
          provideFirebaseApp(() => initializeApp(COMMON_CONFIG_TOO, appName)),
          { provide: Auth, useValue: mockAuth },
          provideAnalytics(factory),
          ScreenTrackingService,
          UserTrackingService,
        ],
      });

      TestBed.inject(EnvironmentInjector);
      const userTracking = TestBed.inject(UserTrackingService);
      await expectAsync(userTracking.initialized).toBeResolved();
      await flushAsync();

      expect(factory).not.toHaveBeenCalled();
      expect(mockAuth.onAuthStateChanged).not.toHaveBeenCalled();
      expect(() => TestBed.resetTestingModule()).not.toThrow();
    });

    it('does not throw when destroyed before isSupported() resolves', async () => {
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => createMockAnalytics(appName));
      const mockAuth = {
        onAuthStateChanged: jasmine.createSpy('onAuthStateChanged').and.returnValue(() => undefined),
      };
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          provideLocationMocks(),
          provideFirebaseApp(() => initializeApp(COMMON_CONFIG_TOO, appName)),
          { provide: Auth, useValue: mockAuth },
          provideAnalytics(factory),
          ScreenTrackingService,
          UserTrackingService,
        ],
      });

      TestBed.inject(EnvironmentInjector);
      expect(() => TestBed.resetTestingModule()).not.toThrow();
      await flushAsync();

      expect(factory).not.toHaveBeenCalled();
      expect(mockAuth.onAuthStateChanged).not.toHaveBeenCalled();
    });

  });

});

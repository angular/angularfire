import { provideLocationMocks } from '@angular/common/testing';
import {
  ApplicationInitStatus,
  Component,
  EnvironmentInjector,
  PLATFORM_ID,
  isDevMode,
  provideAppInitializer,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LogLevel, setLogLevel } from '@angular/fire';
import {
  Analytics,
  ScreenTrackingService,
  UserTrackingService,
  getAnalytics,
  provideAnalytics,
} from '@angular/fire/analytics';
import { FirebaseApp, getApp, initializeApp, provideFirebaseApp } from '@angular/fire/app';
import { Auth } from '@angular/fire/auth';
import { Router, provideRouter } from '@angular/router';
import { isSupported } from 'firebase/analytics';
import { COMMON_CONFIG_TOO } from '../test-config';
import { rando } from '../utils';

@Component({ selector: 'app-first-screen', template: '' })
class FirstScreenComponent {}

@Component({ selector: 'app-second-screen', template: '' })
class SecondScreenComponent {}

@Component({ selector: 'app-side-screen', template: '' })
class SideScreenComponent {}

const TEST_ROUTES = [
  { path: 'first', component: FirstScreenComponent },
  { path: 'second', component: SecondScreenComponent },
  { path: 'side', outlet: 'aux', component: SideScreenComponent },
];

type GtagEntry = ArrayLike<any>;

const getDataLayer = (): GtagEntry[] => {
  const windowWithDataLayer: Window & { dataLayer?: GtagEntry[] } = window;
  return windowWithDataLayer.dataLayer ?? [];
};

const getScreenViews = (startIndex: number, measurementId: string) =>
  getDataLayer()
    .slice(startIndex)
    .filter(entry => entry[0] === 'event' && entry[1] === 'screen_view' && entry[2]?.send_to === measurementId)
    .map((entry): Record<string, any> => entry[2]);

const getUserIdConfigs = (startIndex: number, measurementId: string) =>
  getDataLayer()
    .slice(startIndex)
    .filter(entry => entry[0] === 'config' && entry[1] === measurementId && 'user_id' in (entry[2] ?? {}))
    .map((entry): Record<string, any> => entry[2]);

const waitFor = async (condition: () => boolean, timeoutMs = 4000) => {
  const startedAt = Date.now();
  while (!condition() && Date.now() - startedAt < timeoutMs) {
    await new Promise<void>(resolve => setTimeout(resolve, 10));
  }
};

const createMockAnalytics = (appName: string): Analytics => ({ app: getApp(appName) });

const createAnalyticsConfig = (suffix: string) => ({
  ...COMMON_CONFIG_TOO,
  appId: `1:000000000000:web:${suffix}`,
  measurementId: `G-${suffix}`,
});

const defaultLogLevel = () => isDevMode() && typeof Zone !== 'undefined' ? LogLevel.WARN : LogLevel.SILENT;

describe('Analytics', () => {
  let app: FirebaseApp;
  let analytics: Analytics;
  let providedAnalytics: Analytics;
  let appName: string;

  /* Firebase holds every gtag event until all of its config requests settle, so these are answered locally,
   * with a status it does not retry. It must be beforeAll: the request leaves after a synchronous spec ends. */
  beforeAll(() => {
    const realFetch = window.fetch.bind(window);
    spyOn(window, 'fetch').and.callFake((resource: RequestInfo | URL, options?: RequestInit) => {
      const url = resource instanceof Request ? resource.url : String(resource);
      return url.startsWith('https://firebase.googleapis.com/')
        ? Promise.resolve(new Response('{}', { status: 404 }))
        : realFetch(resource, options);
    });
  });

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
      await TestBed.inject(ApplicationInitStatus).donePromise;
      await isSupported();
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      expect(factory).not.toHaveBeenCalled();

      TestBed.inject(Analytics);
      expect(factory).toHaveBeenCalledTimes(1);
    });

    it('eagerly initializes ScreenTrackingService with provideAnalytics and logs screen views for two outlets without warnings', async () => {
      const config = createAnalyticsConfig(rando().slice(0, 10));
      const dataLayerStart = getDataLayer().length;
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => getAnalytics(getApp(appName)));
      const warnSpy = spyOn(console, 'warn');
      appName = rando();
      setLogLevel(LogLevel.VERBOSE);
      try {
        TestBed.configureTestingModule({
          providers: [
            provideRouter(TEST_ROUTES),
            provideLocationMocks(),
            provideFirebaseApp(() => initializeApp(config, appName)),
            provideAnalytics(factory),
            ScreenTrackingService,
          ],
        });

        TestBed.inject(EnvironmentInjector);
        await TestBed.inject(ApplicationInitStatus).donePromise;
        await waitFor(() => factory.calls.count() === 1);

        const router = TestBed.inject(Router);
        await router.navigateByUrl('/first(aux:side)');
        await waitFor(() => getScreenViews(dataLayerStart, config.measurementId).length >= 2);

        const screenViews = getScreenViews(dataLayerStart, config.measurementId);
        expect(factory).toHaveBeenCalledTimes(1);
        expect(screenViews.map(event => ({ screen_class: event.screen_class, outlet: event.outlet }))).toEqual([
          { screen_class: 'app-first-screen', outlet: 'primary' },
          { screen_class: 'app-side-screen', outlet: 'aux' },
        ]);
        expect(warnSpy.calls.allArgs().map(args => String(args[0])).filter(message => message.includes('Firebase API called outside injection context:'))).toEqual([]);
      } finally {
        setLogLevel(defaultLogLevel());
      }
    });

    it('logs all navigations made before UserTrackingService receives the first auth state', async () => {
      const config = createAnalyticsConfig(rando().slice(0, 10));
      const dataLayerStart = getDataLayer().length;
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => getAnalytics(getApp(appName)));
      let emitAuth: ((user: { uid: string } | null) => void) | undefined;
      const mockAuth = {
        onAuthStateChanged: jasmine.createSpy('onAuthStateChanged').and.callFake((next: (user: { uid: string } | null) => void) => {
          emitAuth = next;
          return () => undefined;
        }),
      };
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          provideRouter(TEST_ROUTES),
          provideLocationMocks(),
          provideFirebaseApp(() => initializeApp(config, appName)),
          { provide: Auth, useValue: mockAuth },
          provideAnalytics(factory),
          ScreenTrackingService,
          UserTrackingService,
        ],
      });

      TestBed.inject(EnvironmentInjector);
      await TestBed.inject(ApplicationInitStatus).donePromise;
      await waitFor(() => !!emitAuth);

      const router = TestBed.inject(Router);
      await router.navigateByUrl('/first(aux:side)');
      await router.navigateByUrl('/second');
      await new Promise<void>(resolve => setTimeout(resolve, 20));
      expect(getScreenViews(dataLayerStart, config.measurementId)).toEqual([]);

      emitAuth?.({ uid: 'test-uid' });
      await expectAsync(TestBed.inject(UserTrackingService).initialized).toBeResolved();
      await waitFor(() =>
        getUserIdConfigs(dataLayerStart, config.measurementId).length >= 1 &&
        getScreenViews(dataLayerStart, config.measurementId).length >= 3
      );

      expect(getUserIdConfigs(dataLayerStart, config.measurementId)[0].user_id).toBe('test-uid');
      expect(getScreenViews(dataLayerStart, config.measurementId).map(event => event.screen_class)).toEqual([
        'app-first-screen',
        'app-side-screen',
        'app-second-screen',
      ]);
    });

    it('eagerly initializes UserTrackingService with provideAnalytics and subscribes to Auth without warnings or errors', async () => {
      const config = createAnalyticsConfig(rando().slice(0, 10));
      const dataLayerStart = getDataLayer().length;
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => getAnalytics(getApp(appName)));
      const warnSpy = spyOn(console, 'warn');
      const errorSpy = spyOn(console, 'error');
      const mockAuth = {
        onAuthStateChanged: jasmine.createSpy('onAuthStateChanged').and.callFake((next: (user: { uid: string } | null) => void) => {
          next({ uid: 'test-uid' });
          return () => undefined;
        }),
      };
      appName = rando();
      setLogLevel(LogLevel.VERBOSE);
      try {
        TestBed.configureTestingModule({
          providers: [
            provideFirebaseApp(() => initializeApp(config, appName)),
            { provide: Auth, useValue: mockAuth },
            provideAnalytics(factory),
            UserTrackingService,
          ],
        });

        TestBed.inject(EnvironmentInjector);
        await TestBed.inject(ApplicationInitStatus).donePromise;
        await waitFor(() => mockAuth.onAuthStateChanged.calls.count() === 1);
        await expectAsync(TestBed.inject(UserTrackingService).initialized).toBeResolved();
        await waitFor(() => getUserIdConfigs(dataLayerStart, config.measurementId).length >= 1);

        expect(factory).toHaveBeenCalledTimes(1);
        expect(mockAuth.onAuthStateChanged).toHaveBeenCalledTimes(1);
        expect(getUserIdConfigs(dataLayerStart, config.measurementId)[0].user_id).toBe('test-uid');
        expect(warnSpy.calls.allArgs().map(args => String(args[0])).filter(message => message.includes('Firebase API called outside injection context:'))).toEqual([]);
        expect(errorSpy.calls.allArgs().map(args => args.map(String).join(' ')).filter(message => message.includes('gtagFunction'))).toEqual([]);
      } finally {
        setLogLevel(defaultLogLevel());
      }
    });

    it('starts both tracking services without provideAuth and still logs screen views', async () => {
      const config = createAnalyticsConfig(rando().slice(0, 10));
      const dataLayerStart = getDataLayer().length;
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => getAnalytics(getApp(appName)));
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          provideRouter(TEST_ROUTES),
          provideLocationMocks(),
          provideFirebaseApp(() => initializeApp(config, appName)),
          provideAnalytics(factory),
          ScreenTrackingService,
          UserTrackingService,
        ],
      });

      TestBed.inject(EnvironmentInjector);
      await TestBed.inject(ApplicationInitStatus).donePromise;
      await expectAsync(TestBed.inject(UserTrackingService).initialized).toBeResolved();

      const router = TestBed.inject(Router);
      await router.navigateByUrl('/first');
      await waitFor(() => getScreenViews(dataLayerStart, config.measurementId).length >= 1);

      expect(factory).toHaveBeenCalledTimes(1);
      expect(getScreenViews(dataLayerStart, config.measurementId).map(event => event.screen_class)).toEqual([
        'app-first-screen',
      ]);
    });

    it('waits for app initializers before initializing tracking services', async () => {
      let firebaseConfig: ReturnType<typeof createAnalyticsConfig> | undefined;
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => getAnalytics(getApp(appName)));
      const mockAuth = {
        onAuthStateChanged: jasmine.createSpy('onAuthStateChanged').and.callFake((next: (user: { uid: string } | null) => void) => {
          next({ uid: 'test-uid' });
          return () => undefined;
        }),
      };
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          provideAppInitializer(async () => {
            await new Promise<void>(resolve => setTimeout(resolve, 10));
            firebaseConfig = createAnalyticsConfig(rando().slice(0, 10));
          }),
          provideRouter(TEST_ROUTES),
          provideLocationMocks(),
          provideFirebaseApp(() => initializeApp(firebaseConfig, appName)),
          { provide: Auth, useValue: mockAuth },
          provideAnalytics(factory),
          ScreenTrackingService,
          UserTrackingService,
        ],
      });

      TestBed.inject(EnvironmentInjector);
      await TestBed.inject(ApplicationInitStatus).donePromise;
      await waitFor(() => mockAuth.onAuthStateChanged.calls.count() === 1);

      expect(firebaseConfig).toBeDefined();
      expect(factory).toHaveBeenCalledTimes(1);
      expect(mockAuth.onAuthStateChanged).toHaveBeenCalledTimes(1);
      await expectAsync(TestBed.inject(UserTrackingService).initialized).toBeResolved();
    });

    it('waits for app initializers before initializing ScreenTrackingService alone', async () => {
      let firebaseConfig: ReturnType<typeof createAnalyticsConfig> | undefined;
      const dataLayerStart = getDataLayer().length;
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => getAnalytics(getApp(appName)));
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          provideAppInitializer(async () => {
            await new Promise<void>(resolve => setTimeout(resolve, 30));
            firebaseConfig = createAnalyticsConfig(rando().slice(0, 10));
          }),
          provideRouter(TEST_ROUTES),
          provideLocationMocks(),
          provideFirebaseApp(() => initializeApp(firebaseConfig, appName)),
          provideAnalytics(factory),
          ScreenTrackingService,
        ],
      });

      TestBed.inject(EnvironmentInjector);
      await TestBed.inject(ApplicationInitStatus).donePromise;
      await waitFor(() => factory.calls.count() === 1);

      expect(firebaseConfig).toBeDefined();
      expect(factory).toHaveBeenCalledTimes(1);

      const router = TestBed.inject(Router);
      await router.navigateByUrl('/first');
      await waitFor(() => getScreenViews(dataLayerStart, firebaseConfig.measurementId).length >= 1);

      expect(getScreenViews(dataLayerStart, firebaseConfig.measurementId).map(event => event.screen_class)).toEqual([
        'app-first-screen',
      ]);
    });

    it('does not initialize analytics or request Auth on the server', async () => {
      const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => createMockAnalytics(appName));
      const mockAuth = {
        onAuthStateChanged: jasmine.createSpy('onAuthStateChanged').and.returnValue(() => undefined),
      };
      const authFactory = jasmine.createSpy('authFactory').and.returnValue(mockAuth);
      appName = rando();
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM_ID, useValue: 'server' },
          provideRouter(TEST_ROUTES),
          provideLocationMocks(),
          provideFirebaseApp(() => initializeApp(COMMON_CONFIG_TOO, appName)),
          { provide: Auth, useFactory: authFactory },
          provideAnalytics(factory),
          ScreenTrackingService,
          UserTrackingService,
        ],
      });

      TestBed.inject(EnvironmentInjector);
      await TestBed.inject(ApplicationInitStatus).donePromise;
      await expectAsync(TestBed.inject(UserTrackingService).initialized).toBeResolved();
      await isSupported();
      await new Promise<void>(resolve => setTimeout(resolve, 0));

      expect(factory).not.toHaveBeenCalled();
      expect(authFactory).not.toHaveBeenCalled();
      expect(mockAuth.onAuthStateChanged).not.toHaveBeenCalled();
      expect(() => TestBed.resetTestingModule()).not.toThrow();
    });

    it('does not initialize tracking services when destroyed before app initializers complete', async () => {
      const unhandledRejections: unknown[] = [];
      const errorSpy = spyOn(console, 'error');
      const onRejection = (event: PromiseRejectionEvent) => {
        unhandledRejections.push(event.reason);
      };
      window.addEventListener('unhandledrejection', onRejection);
      try {
        const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => createMockAnalytics(appName));
        const mockAuth = {
          onAuthStateChanged: jasmine.createSpy('onAuthStateChanged').and.returnValue(() => undefined),
        };
        const authFactory = jasmine.createSpy('authFactory').and.returnValue(mockAuth);
        appName = rando();
        TestBed.configureTestingModule({
          providers: [
            provideAppInitializer(() => new Promise<void>(resolve => setTimeout(resolve, 20))),
            provideRouter(TEST_ROUTES),
            provideLocationMocks(),
            provideFirebaseApp(() => initializeApp(COMMON_CONFIG_TOO, appName)),
            { provide: Auth, useFactory: authFactory },
            provideAnalytics(factory),
            ScreenTrackingService,
            UserTrackingService,
          ],
        });

        TestBed.inject(EnvironmentInjector);
        expect(() => TestBed.resetTestingModule()).not.toThrow();
        await new Promise<void>(resolve => setTimeout(resolve, 40));
        await isSupported();
        await new Promise<void>(resolve => setTimeout(resolve, 10));

        expect(factory).not.toHaveBeenCalled();
        expect(authFactory).not.toHaveBeenCalled();
        expect(mockAuth.onAuthStateChanged).not.toHaveBeenCalled();
        expect(unhandledRejections).toEqual([]);
        expect(errorSpy.calls.allArgs().map(args => args.map(String).join(' ')).filter(message => message.includes('NG0205'))).toEqual([]);
      } finally {
        window.removeEventListener('unhandledrejection', onRejection);
      }
    });

    it('does not throw or reject when destroyed before isSupported() resolves', async () => {
      const unhandledRejections: unknown[] = [];
      const errorSpy = spyOn(console, 'error');
      const onRejection = (event: PromiseRejectionEvent) => {
        unhandledRejections.push(event.reason);
      };
      window.addEventListener('unhandledrejection', onRejection);
      try {
        const factory = jasmine.createSpy('analyticsFactory').and.callFake(() => createMockAnalytics(appName));
        const mockAuth = {
          onAuthStateChanged: jasmine.createSpy('onAuthStateChanged').and.returnValue(() => undefined),
        };
        const authFactory = jasmine.createSpy('authFactory').and.returnValue(mockAuth);
        appName = rando();
        TestBed.configureTestingModule({
          providers: [
            provideRouter(TEST_ROUTES),
            provideLocationMocks(),
            provideFirebaseApp(() => initializeApp(COMMON_CONFIG_TOO, appName)),
            { provide: Auth, useFactory: authFactory },
            provideAnalytics(factory),
            ScreenTrackingService,
            UserTrackingService,
          ],
        });

        TestBed.inject(ScreenTrackingService);
        TestBed.inject(UserTrackingService);
        expect(() => TestBed.resetTestingModule()).not.toThrow();
        await isSupported();
        await new Promise<void>(resolve => setTimeout(resolve, 10));

        expect(factory).not.toHaveBeenCalled();
        expect(authFactory).not.toHaveBeenCalled();
        expect(mockAuth.onAuthStateChanged).not.toHaveBeenCalled();
        expect(unhandledRejections).toEqual([]);
        expect(errorSpy.calls.allArgs().map(args => args.map(String).join(' ')).filter(message => message.includes('NG0205'))).toEqual([]);
      } finally {
        window.removeEventListener('unhandledrejection', onRejection);
      }
    });

  });

});

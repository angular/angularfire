import { isPlatformBrowser } from '@angular/common';
import { Injectable, Injector, NgZone, OnDestroy, PLATFORM_ID } from '@angular/core';
import { VERSION } from '@angular/fire';
import { Auth } from '@angular/fire/auth';
import { isSupported, setUserId } from 'firebase/analytics';
import { registerVersion } from 'firebase/app';
import { authState } from 'rxfire/auth';
import { Subscription } from 'rxjs';
import { Analytics } from './analytics';

@Injectable()
export class UserTrackingService implements OnDestroy {

  public readonly initialized: Promise<void>;
  private disposables: Subscription[] = [];
  private destroyed = false;

  constructor(
    zone: NgZone,
    injector: Injector,
  ) {
    registerVersion('angularfire', VERSION.full, 'user-tracking');
    if (!isPlatformBrowser(injector.get(PLATFORM_ID))) {
      this.initialized = Promise.resolve();
      return;
    }
    let resolveInitialized: () => void;
    this.initialized = zone.runOutsideAngular(() => new Promise(resolve => { resolveInitialized = resolve; }));
    zone.runOutsideAngular(() => {
      isSupported().then(supported => {
        if (this.destroyed || !supported) {
          resolveInitialized();
          return;
        }
        const analytics = injector.get(Analytics, null);
        const auth = analytics ? injector.get(Auth, null) : null;
        if (analytics && auth) {
          this.disposables = [
            // TODO add credential tracking back in
            authState(auth).subscribe(user => {
              setUserId(analytics, user?.uid ?? null);
              resolveInitialized();
            }),
          ];
        } else {
          resolveInitialized();
        }
      });
    });
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.disposables.forEach(it => it.unsubscribe());
  }
}

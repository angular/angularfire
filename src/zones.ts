 
import {
  EnvironmentInjector,
  Injectable,
  NgZone,
  PendingTasks,
  inject,
  isDevMode,
  runInInjectionContext
} from '@angular/core';
import { pendingUntilEvent } from '@angular/core/rxjs-interop';
import {
  Observable,
  SchedulerAction,
  SchedulerLike,
  Subscription,
  queueScheduler
} from 'rxjs';
import { AsapAction } from 'rxjs/internal/scheduler/AsapAction';
import { AsapScheduler } from 'rxjs/internal/scheduler/AsapScheduler';
import { observeOn, subscribeOn } from 'rxjs/operators';

declare const Zone: {current: unknown} | undefined;

const microtaskScheduler = new AsapScheduler(AsapAction);

export enum LogLevel {
  "SILENT" = 0, 
  "WARN" = 1,
  "VERBOSE" = 2,
}


var currentLogLevel = (isDevMode() && typeof Zone !== "undefined") ? LogLevel.WARN : LogLevel.SILENT;

export const setLogLevel = (logLevel: LogLevel) => currentLogLevel = logLevel;

/**
 * Schedules tasks so that they are invoked inside the Zone that is passed in the constructor.
 */
export class ɵZoneScheduler implements SchedulerLike {
  constructor(private zone: any, private delegate: any = queueScheduler) {
  }

  now() {
    return this.delegate.now();
  }

  schedule(work: (this: SchedulerAction<any>, state?: any) => void, delay?: number, state?: any): Subscription {
    const targetZone = this.zone;
    // Wrap the specified work function to make sure that if nested scheduling takes place the
    // work is executed in the correct zone
    const workInZone = function(this: SchedulerAction<any>, state: any) {
      if (targetZone) {
        targetZone.runGuarded(() => {
          work.apply(this, [state]);
        });
      } else {
        work.apply(this, [state]);
      }
    };

    /* Delivery re-enters the target zone through runGuarded above, whatever zone the delegate's
     * microtask or timer runs in. The delegate must always schedule asynchronously, so firebase
     * emissions are never synchronous, and with the asap delegate a positive delay falls back to a
     * timer, so callers must keep the delay at zero to keep microtask delivery. Specifying a delay
     * causes issues with the queueScheduler delegate. */
    return this.delegate.schedule(workInZone, delay, state);
  }
}

@Injectable({
  providedIn: 'root',
})
export class ɵAngularFireSchedulers {
  public readonly outsideAngular: ɵZoneScheduler;
  public readonly insideAngular: ɵZoneScheduler;

  constructor() {
    const ngZone = inject(NgZone);
    this.outsideAngular = ngZone.runOutsideAngular(
      () => new ɵZoneScheduler(typeof Zone === 'undefined' ? undefined : Zone.current)
    );
    this.insideAngular = ngZone.run(
      () => new ɵZoneScheduler(
        typeof Zone === 'undefined' ? undefined : Zone.current,
        microtaskScheduler
      )
    );
  }
}

var alreadyWarned = false;
function warnOutsideInjectionContext(original: any, logLevel: LogLevel) {
  if (!alreadyWarned && (currentLogLevel > LogLevel.SILENT || isDevMode())) {
    alreadyWarned = true;
    console.warn("Calling Firebase APIs outside of an Injection context may destabilize your application leading to subtle change-detection and hydration bugs. Find more at https://github.com/angular/angularfire/blob/main/docs/zones.md");
  }
  if (currentLogLevel >= logLevel) {
    console.warn(`Firebase API called outside injection context: ${original.name}`);
  }
}

function runOutsideAngular<T>(fn: (...args: any[]) => T): T {
  const ngZone = inject(NgZone, { optional: true });
  if (!ngZone) {return fn();}
  return ngZone.runOutsideAngular(() => fn());
}

function run<T>(fn: (...args: any[]) => T): T {
  const ngZone = inject(NgZone, { optional: true });
  if (!ngZone) {return fn();}
  return ngZone.run(() => fn());
}

const zoneWrapFn = (
  it: (...args: any[]) => any,
  taskDone: VoidFunction | undefined,
  injector: EnvironmentInjector,
) => {
  return (...args: any[]) => {
    // The pending task is removed right after the callback body, in a finally so a callback that throws does not leave it behind.
    try {
      // Firebase can call a handler after the app is destroyed, and entering a destroyed injector throws NG0205.
      if (injector.destroyed) {
        return it.apply(this, args);
      }
      return runInInjectionContext(injector, () => run(() => it.apply(this, args)));
    } finally {
      taskDone?.();
    }
  };
};

/** Firebase also takes a handler as an object, and data-connect's subscribe spells its members onNext, onErr, onComplete. */
const observerKeys = ['next', 'error', 'complete', 'onNext', 'onErr', 'onComplete'];

const isObserverLike = (value: unknown): value is object =>
  typeof value === 'object' && value !== null &&
  observerKeys.some(key => typeof Reflect.get(value, key) === 'function');

/** A copy is handed to Firebase so the caller can reuse the same observer for several calls. */
const zoneWrapObserver = (
  observer: object,
  taskDone: VoidFunction | undefined,
  injector: EnvironmentInjector,
): object => {
  const wrapped: Record<string, unknown> = { ...observer };
  for (const key of observerKeys) {
    const member = Reflect.get(observer, key);
    if (typeof member === 'function') {
      wrapped[key] = zoneWrapFn(member.bind(observer), taskDone, injector);
    }
  }
  return wrapped;
};

/**
 * Firebase also takes classes, such as the auth persistence types, and creates the instances itself.
 * A frozen function has a read-only prototype too, so the source text is checked as well.
 */
const isClass = (fn: object): boolean =>
  Object.getOwnPropertyDescriptor(fn, 'prototype')?.writable === false && /^class\b/.test(Function.prototype.toString.call(fn));

/**
 * `acceptsObserver` is set by tools/build.ts only for functions whose declared parameters include an
 * observer, so a data object that happens to have a next, error or complete method reaches every
 * other function untouched.
 */
export const ɵzoneWrap = <T= unknown>(it: T, blockUntilFirst: boolean, logLevel?: LogLevel, acceptsObserver = false): T => {
  logLevel ||= blockUntilFirst ? LogLevel.WARN : LogLevel.VERBOSE;
  // function() is needed for the arguments object
  return function () {
    let taskDone: VoidFunction | undefined;
    const _arguments = arguments;
    let schedulers: ɵAngularFireSchedulers;
    let pendingTasks: PendingTasks;
    let injector: EnvironmentInjector;
    try {
      schedulers = inject(ɵAngularFireSchedulers);
      pendingTasks = inject(PendingTasks);
      injector = inject(EnvironmentInjector);
    } catch (_) {
      warnOutsideInjectionContext(it, logLevel);
      return (it as any).apply(this, _arguments);
    }
    /* if this is a callback, a function or an observer object, e.g. onSnapshot, we should create a
     * pending task and complete it only once one of the callback functions is tripped. */
    for (let i = 0; i < arguments.length; i++) {
      const argument = _arguments[i];
      const isFunction = typeof argument === 'function' && !isClass(argument);
      if (!isFunction && !(acceptsObserver && isObserverLike(argument))) {
        continue;
      }
      if (blockUntilFirst) {
        taskDone ||= run(() => pendingTasks.add());
      }
      _arguments[i] = isFunction
        ? zoneWrapFn(argument, taskDone, injector)
        : zoneWrapObserver(argument, taskDone, injector);
    }
    const ret = runOutsideAngular(() => (it as any).apply(this, _arguments));
    if (!blockUntilFirst) {
      if (ret instanceof Observable) {
        return ret.pipe(
          subscribeOn(schedulers.outsideAngular),
          observeOn(schedulers.insideAngular),
        );
      } else {
        return run(() => ret);
      }
    }
    if (ret instanceof Observable) {
      return ret.pipe(
        subscribeOn(schedulers.outsideAngular),
        observeOn(schedulers.insideAngular),
        pendingUntilEvent(injector),
      );
    } else if (ret instanceof Promise) {
       
      return run(
        () => {
          const removeTask = pendingTasks.add();
          return new Promise((resolve, reject) => {
            ret.then(resolve, reject).finally(removeTask);
        });
      });
    } else if (typeof ret === 'function' && taskDone) {
      // Handle unsubscribe
      // function() is needed for the arguments object
      return function () {
        try {
          return ret.apply(this, arguments);
        } finally {
          taskDone();
        }
      };
    } else {
      // TODO how do we handle storage uploads in Zone? and other stuff with cancel() etc?
      return run(() => ret);
    }
  } as any;
};

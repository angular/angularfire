# 4. Querying lists

> **NOTE**: [AngularFire has a new tree-shakable API](../../../README.md#developer-guide), you're looking at the documentation for the compatability version of the library. [See the v7 upgrade guide for more information on this change.](../../version-7-upgrade.md).

## Creating a query with primitive/scalar values

Queries are created by building on the [`firebase.database.Reference`](https://firebase.google.com/docs/reference/js/v8/firebase.database.Reference).

```ts
db.list('/items', ref => ref.orderByChild('size').equalTo('large'))
```

### Query options

| Method   | Purpose            |
| ---------|--------------------|
| `orderByChild` | Specify a child to order by. |
| `orderByKey` | Boolean to order by Firebase Database keys. |
| `orderByValue` | Specify a value to order by. |
| ~~`orderByPriority`~~<sup>1</sup> | Boolean to order by Firebase Database priority.|
| `equalTo`<sup>2</sup> | Limit list to items that contain certain value. |
| `limitToFirst` | Sets the maximum number of items to return from the beginning of the ordered list of results. |
| `limitToLast` | Sets the maximum number of items to return from the end of the ordered list of results. |
| `startAt`<sup>2</sup> | Return items greater than or equal to the specified key or value, depending on the order-by method chosen. |
| `endAt`<sup>2</sup> | Return items less than or equal to the specified key or value, depending on the order-by method chosen. |

<sup>1</sup> [This is the old way of doing things and is no longer recommended for use](https://youtu.be/3WTQZV5-roY?t=3m). Anything you can achieve with `orderByPriority` you should be doing with `orderByChild`.

<sup>2</sup> The Firebase SDK supports an optional `key` parameter for [`startAt`](https://firebase.google.com/docs/reference/js/v8/firebase.database.Reference#startat), [`endAt`](https://firebase.google.com/docs/reference/js/v8/firebase.database.Reference#endat), and [`equalTo`](https://firebase.google.com/docs/reference/js/v8/firebase.database.Reference#equalto) when ordering by child, value, or priority. You can specify the `key` parameter using an object literal that contains the `value` and the `key`. For example: `startAt: { value: 'some-value', key: 'some-key' }`.

To learn more about how sorting and ordering data works in Firebase, check out the Firebase documentation on [working with lists of data](https://firebase.google.com/docs/database/web/lists-of-data#sorting_and_filtering_data).

## Invalid query combinations

**Queries can only be ordered by one method.** This means you can only specify
`orderByChild`, `orderByKey`, `orderByPriority`, or `orderByValue`.

```ts
// WARNING: Do not copy and paste. This will not work!
ref.orderByChild('size').equalTo('large').orderByKey(true)
```

You can only use `limitToFirst` or `limitToLast`, but not both in combination.

```ts
// WARNING: Do not copy and paste. This will not work!
ref.limitToFirst(10).limitToLast(100)
```

## Dynamic querying

To enable dynamic queries one should lean on RxJS Operators like `switchMap`.

Each value from the `Subject` selects a new query through `switchMap`. Pass the AngularFireDatabase service and an `EnvironmentInjector` from your component constructor to `createSizeQuery`. The callback uses that injector to create the query each time the size changes.

```ts
import { EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { AngularFireDatabase } from '@angular/fire/compat/database';
import { Subject, switchMap } from 'rxjs';

export function createSizeQuery(db: AngularFireDatabase, injector: EnvironmentInjector) {
  const size$ = new Subject<string>();
  const queryObservable = size$.pipe(
    switchMap(size =>
      runInInjectionContext(injector, () =>
        db.list('/items', ref => ref.orderByChild('size').equalTo(size)).valueChanges()
      )
    )
  );

  return { queryObservable, size$ };
}
```

Subscribe to the returned observable. Call `size$.next()` when the size changes, including after the constructor returns. A later call such as `size$.next('small')` replaces the active query.

```ts
const { queryObservable, size$ } = createSizeQuery(db, injector);
queryObservable.subscribe(queriedItems => console.log(queriedItems));
size$.next('large');
```

**Example app:**
 
[See this example in action on StackBlitz](https://stackblitz.com/edit/angularfire-db-api-s8ip7m).

```ts
import { AsyncPipe } from '@angular/common';
import { Component, EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { AngularFireDatabase, SnapshotAction } from '@angular/fire/compat/database';
import { Observable, Subscription, BehaviorSubject } from 'rxjs';
import { switchMap } from 'rxjs/operators';

@Component({
  selector: 'app-root',
  imports: [AsyncPipe],
  template: `
  <h1>Firebase widgets!</h1>
  @if (items$ | async; as items) {
    <ul>
      @for (item of items; track item.payload.key) {
        <li>
          {{ item.payload.val().text }}
          <code>{{ item.payload.key }}</code>
        </li>
      }
    </ul>
    @if (items.length === 0) {
      <div>No results, try clearing filters</div>
    }
  } @else {
    Loading&hellip;
  }
  <div>
    <h4>Filter by size</h4>
    <button (click)="filterBy('small')">Small</button>
    <button (click)="filterBy('medium')">Medium</button>
    <button (click)="filterBy('large')">Large</button>
    <button (click)="filterBy('x-large')">Extra Large</button>
    @if (size$.getValue()) {
      <button (click)="filterBy(null)">
        <em>clear filter</em>
      </button>
    }
  </div>
  `,
})
export class AppComponent {
  items$: Observable<SnapshotAction<any>[]>;
  size$: BehaviorSubject<string|null>;
  
  constructor(db: AngularFireDatabase, injector: EnvironmentInjector) {
    this.size$ = new BehaviorSubject<string|null>(null);
    this.items$ = this.size$.pipe(
      switchMap(size => 
        // This callback runs outside of an injection context, which list() needs
        runInInjectionContext(injector, () => db.list('/items', ref =>
          size ? ref.orderByChild('size').equalTo(size) : ref
        ).snapshotChanges())
      )
    );
  }
  filterBy(size: string|null) {
    this.size$.next(size);
  }
}
```

**To run the above example as is, you need to have sample data in you firebase database with the following structure:**
 
 ```json
{
  "items": {
    "a" : {
      "size" : "small",
      "text" : "small thing"
    },
    "b" : {
      "size" : "medium",
      "text" : "medium sample"
    },
    "c" : {
      "size" : "large",
      "text" : "large widget"
    }
  }
}
 ```

### [Next Step: Getting started with Firebase Authentication](../auth/getting-started.md)

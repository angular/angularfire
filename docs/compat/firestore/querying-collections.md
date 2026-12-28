# 4. Querying Collections in AngularFirestore

> Firestore has [powerful querying syntax](https://firebase.google.com/docs/firestore/query-data/queries) and the `AngularFirestoreCollection` provides a thin wrapper around it. This keeps you from having to learn two query syntax systems.
If you know the [Firestore query API](https://firebase.google.com/docs/reference/js/v8/firebase.firestore.Query) then you know how to query in AngularFirestore.

> **NOTE**: [AngularFire has a new tree-shakable API](../../../README.md#developer-guide), you're looking at the documentation for the compatability version of the library. [See the v7 upgrade guide for more information on this change.](../../version-7-upgrade.md).

## Creating a query with primitive/scalar values

Queries are created by building on the [`firebase.firestore.CollectionReference`](https://firebase.google.com/docs/reference/js/v8/firebase.firestore.CollectionReference).

```ts
afs.collection('items', ref => ref.where('size', '==', 'large'))
```

### Query options

| method   | purpose            |
| ---------|--------------------|
| `where` | Create a new query. *Can be chained to form complex queries.* |
| `orderBy` | Sort by the specified field, in descending or ascending order. |
| `limit` | Sets the maximum number of items to return. |
| `startAt` | Results start at the provided document (inclusive). |
| `startAfter` | Results start after the provided document (exclusive). |
| `endAt` | Results end at the provided document (inclusive). |
| `endBefore` | Results end before the provided document (exclusive). |

[To learn more about querying and sorting in Firestore, check out the Firebase documentation](https://firebase.google.com/docs/firestore/query-data/queries).

## Invalid query combinations

Range filters can only be specified on a single field:

```ts
// WARNING: Do not copy and paste. This will not work!
ref.where('state', '>=', 'CA')
   .where('population', '>', 100000)
```

Range filter and orderBy cannot be on different fields:

```ts
// WARNING: Do not copy and paste. This will not work!
ref.where('population', '>', 100000).orderBy('country')
```

Range filters / orderBy cannot be used in conjuction with user-defined data, they require composite indexes be defined on the specific fields.

```ts
// WARNING: Do not copy and paste. This will not work!
ref.where('tags.awesome', '==', true).orderBy('population')
```

## Dynamic querying

To enable dynamic queries one should lean on RxJS Operators like `switchMap`.

Each value from the `Subject` selects a new query through `switchMap`. Pass the AngularFirestore service and an `EnvironmentInjector` from your component constructor to `createSizeQuery`. The callback uses that injector to create the query each time the size changes.

```ts
import { EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { AngularFirestore } from '@angular/fire/compat/firestore';
import { Subject, switchMap } from 'rxjs';

export function createSizeQuery(afs: AngularFirestore, injector: EnvironmentInjector) {
  const size$ = new Subject<string>();
  const queryObservable = size$.pipe(
    switchMap(size =>
      runInInjectionContext(injector, () =>
        afs.collection('items', ref => ref.where('size', '==', size)).valueChanges()
      )
    )
  );

  return { queryObservable, size$ };
}
```

Subscribe to the returned observable. Call `size$.next()` when the size changes, including after the constructor returns. A later call such as `size$.next('small')` replaces the active query.

```ts
const { queryObservable, size$ } = createSizeQuery(afs, injector);
queryObservable.subscribe(queriedItems => console.log(queriedItems));
size$.next('large');
```

### Example app
 
[See this example in action on StackBlitz](https://stackblitz.com/edit/angularfire-db-api-fbad9p).

```ts
import { AsyncPipe } from '@angular/common';
import { Component, EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { AngularFirestore, Query } from '@angular/fire/compat/firestore';
import { Observable, BehaviorSubject, combineLatest } from 'rxjs';
import { switchMap } from 'rxjs/operators';

export interface Item {
  text: string;
  color: string;
  size: string;
}

@Component({
  selector: 'app-root',
  imports: [AsyncPipe],
  template: `
  @if (items$ | async; as items) {
    <ul>
      @for (item of items; track $index) {
        <li>
          {{ item.text }}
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
    <button (click)="filterBySize('small')">Small</button>
    <button (click)="filterBySize('medium')">Medium</button>
    <button (click)="filterBySize('large')">Large</button>
    @if (sizeFilter$.getValue()) {
      <button (click)="filterBySize(null)">
        <em>clear filter</em>
      </button>
    }
  </div>
  <div>
    <h4>Filter by color</h4>
    <button (click)="filterByColor('red')">Red</button>
    <button (click)="filterByColor('blue')">Blue</button>
    <button (click)="filterByColor('green')">Green</button>
    @if (colorFilter$.getValue()) {
      <button (click)="filterByColor(null)">
        <em>clear filter</em>
      </button>
    }
  </div>
  `,
})
export class AppComponent {
  items$: Observable<Item[]>;
  sizeFilter$: BehaviorSubject<string|null>;
  colorFilter$: BehaviorSubject<string|null>;
  
  constructor(afs: AngularFirestore, injector: EnvironmentInjector) {
    this.sizeFilter$ = new BehaviorSubject<string|null>(null);
    this.colorFilter$ = new BehaviorSubject<string|null>(null);
    this.items$ = combineLatest(
      this.sizeFilter$,
      this.colorFilter$
    ).pipe(
      switchMap(([size, color]) => 
        // This callback runs outside of an injection context, which collection() needs
        runInInjectionContext(injector, () => afs.collection<Item>('items', ref => {
          let query: Query = ref;
          if (size) { query = query.where('size', '==', size) };
          if (color) { query = query.where('color', '==', color) };
          return query;
        }).valueChanges())
      )
    );
  }
  filterBySize(size: string|null) {
    this.sizeFilter$.next(size); 
  }
  filterByColor(color: string|null) {
    this.colorFilter$.next(color); 
  }
}
```

**To run the above example as is, you need to have sample data in your Firebase database with the following structure:**

```json
{
  "items": {
    "a" : {
      "size"  : "small",
      "text"  : "small thing",
      "color" : "red"
    },
    "b" : {
      "size"  : "medium",
      "text"  : "medium sample",
      "color" : "red"
    },
    "c" : {
      "size"  : "large",
      "text"  : "large widget",
      "color" : "green"
    }
  }
}
```

## Collection Group Queries

To query across collections and sub-collections with the same name anywhere in Firestore, you can use collection group queries.

Collection Group Queries allow you to have a more nested data-structure without sacrificing performance. For example, we could easily query all comments a user posted; even if the comments were stored as a sub-collection under `Articles/**` or even nested deeply (`Articles/**/Comments/**/Comments/**/...`):

```ts
import { AsyncPipe } from '@angular/common';
import { Component, EnvironmentInjector, Input, OnInit, runInInjectionContext } from '@angular/core';
import { AngularFirestore } from '@angular/fire/compat/firestore';
import { Observable } from 'rxjs';

export interface UserComment { user: string; text: string; }

@Component({
  selector: 'app-user-comments',
  imports: [AsyncPipe],
  template: `
    <ul>
      @for (comment of comments$ | async; track $index) {
        <li>
          {{ comment.text }}
        </li>
      }
    </ul>
  `
})
export class UserCommentsComponent implements OnInit {
  @Input({ required: true }) userId!: string;
  comments$!: Observable<(UserComment & { docId: string })[]>;

  constructor(private afs: AngularFirestore, private injector: EnvironmentInjector) { }

  ngOnInit() {
    // Get all the user's comments, no matter how deeply nested
    // ngOnInit runs outside of an injection context, which collectionGroup() needs
    this.comments$ = runInInjectionContext(this.injector, () =>
      this.afs.collectionGroup<UserComment>('Comments', ref => ref.where('user', '==', this.userId))
        .valueChanges({ idField: 'docId' })
    );
  }
}
```

`collectionGroup` returns an `AngularFirestoreCollectionGroup` which is similar to `AngularFirestoreCollection`. The main difference is that `AngularFirestoreCollectionGroup` has no data operation methods such as `add` because it doesn't have a concrete reference.

### [Next Step: Getting started with Firebase Authentication](../auth/getting-started.md)

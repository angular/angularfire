import { readFileSync } from 'fs';
import Module from 'module';
import { join } from 'path';
import { VERSION } from '@angular/fire';
import { HostTree } from '@angular-devkit/schematics';
import { valid as semverValid } from 'semver';
import 'jasmine';

const distRoot = join(process.cwd(), 'dist', 'packages-dist');
const readJsonFile = (filePath: string) => JSON.parse(readFileSync(filePath, 'utf-8'));
const loadBuiltModule = Module.createRequire(join(process.cwd(), 'package.json'));

describe('built package', () => {

  it('replaces ANGULARFIRE2_VERSION in VERSION with the built package version', () => {
    const builtPackage = readJsonFile(join(distRoot, 'package.json'));
    expect(VERSION.full).not.toBe('ANGULARFIRE2_VERSION');
    expect(semverValid(VERSION.full)).not.toBeNull();
    expect(VERSION.full).toBe(builtPackage.version);
  });

  it('populates firebaseFunctionsDependencies in schematics/versions.json from root package.json', () => {
    const rootPackage = readJsonFile(join(process.cwd(), 'package.json'));
    const schematicVersions = readJsonFile(join(distRoot, 'schematics', 'versions.json'));
    for (const pkg of ['firebase-admin', 'firebase-functions']) {
      const expectedVersion = rootPackage.dependencies[pkg] || rootPackage.devDependencies[pkg];
      expect(schematicVersions.firebaseFunctionsDependencies[pkg].version).not.toBe('0.0.0');
      expect(schematicVersions.firebaseFunctionsDependencies[pkg].version).toBe(expectedVersion);
    }
  });

  it('loads resolved versions in compiled schematics', () => {
    const schematicVersions = readJsonFile(join(distRoot, 'schematics', 'versions.json'));
    const { ngUpdate } = loadBuiltModule(join(distRoot, 'schematics', 'update', 'v7', 'index.js'));
    expect(typeof ngUpdate).toBe('function');

    const tree = new HostTree();
    tree.create('package.json', JSON.stringify({
      name: 'test-app',
      dependencies: {
        'firebase-admin': '1.0.0',
        'firebase-functions': '1.0.0',
      },
      devDependencies: {},
    }, null, 2));
    tree.create('angular.json', JSON.stringify({ projects: {} }, null, 2));

    const context = { addTask: () => ({}) };
    ngUpdate()(tree, context);

    const updatedPackage = JSON.parse(tree.readText('package.json'));
    for (const pkg of ['firebase-admin', 'firebase-functions']) {
      const expectedVersion = schematicVersions.firebaseFunctionsDependencies[pkg].version;
      expect(updatedPackage.dependencies[pkg]).not.toBe('0.0.0');
      expect(updatedPackage.dependencies[pkg]).toBe(expectedVersion);
    }
  });

  it('runs the compiled ng add schematic through to its install tasks', () => {
    const { ngAdd } = loadBuiltModule(join(distRoot, 'schematics', 'add', 'index.js'));
    const tree = new HostTree();
    tree.create('package.json', JSON.stringify({ name: 'test-app', dependencies: {} }, null, 2));

    const scheduledTasks: string[] = [];
    const context = {
      addTask: (task: { toConfiguration: () => { name: string } }) => scheduledTasks.push(task.toConfiguration().name),
      logger: { info: () => undefined, warn: () => undefined },
    };
    ngAdd({})(tree, context);

    expect(scheduledTasks).toEqual(['node-package', 'run-schematic']);
  });

  it('replaces ANGULARFIRE2_VERSION in compiled schematics', () => {
    const addIndex = readFileSync(join(distRoot, 'schematics', 'add', 'index.js'), 'utf-8');
    expect(addIndex).not.toContain('ANGULARFIRE2_VERSION');
  });

});

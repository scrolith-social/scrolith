import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const backendRoot = path.resolve(__dirname, '../..');
const manifestPath = path.join(backendRoot, 'package.json');
const lockfilePath = path.join(backendRoot, 'package-lock.json');
const productionTsconfigPath = path.join(backendRoot, 'tsconfig.production.json');

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const lockfile = JSON.parse(readFileSync(lockfilePath, 'utf8'));
const tsconfig = ts.readConfigFile(productionTsconfigPath, ts.sys.readFile);
assert.equal(tsconfig.error, undefined, 'production TypeScript configuration must parse');
const productionConfig = ts.parseJsonConfigFileContent(
  tsconfig.config,
  ts.sys,
  backendRoot,
  undefined,
  productionTsconfigPath,
);

function moduleSpecifier(node: ts.Node): string | undefined {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
    return node.moduleSpecifier.text;
  }

  if (ts.isImportTypeNode(node)
    && ts.isLiteralTypeNode(node.argument)
    && ts.isStringLiteralLike(node.argument.literal)) {
    return node.argument.literal.text;
  }

  if (ts.isCallExpression(node)) {
    const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
    const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
    if ((isRequire || isDynamicImport) && node.arguments.length > 0
      && ts.isStringLiteralLike(node.arguments[0])) {
      return node.arguments[0].text;
    }
  }

  return undefined;
}

function isMongoPackage(specifier: string): boolean {
  return /^(?:mongoose|mongodb)(?:\/|$)/i.test(specifier);
}

test('production TypeScript sources do not import Mongoose or the MongoDB driver', () => {
  assert.deepEqual(productionConfig.errors, [], 'production TypeScript file list must parse');
  const references: string[] = [];

  for (const fileName of productionConfig.fileNames) {
    const source = ts.createSourceFile(
      fileName,
      readFileSync(fileName, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node): void => {
      const specifier = moduleSpecifier(node);
      if (specifier && isMongoPackage(specifier)) {
        references.push(`${path.relative(backendRoot, fileName)} -> ${specifier}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }

  assert.deepEqual(references, []);
});

test('backend manifests and lockfile contain no Mongoose or vulnerable MongoDB driver dependency', () => {
  assert.equal(manifest.dependencies?.mongoose, undefined);
  assert.equal(manifest.dependencies?.mongodb, undefined);
  assert.equal(manifest.devDependencies?.['@types/mongoose'], undefined);

  const packageEntries = Object.entries(lockfile.packages ?? {}) as Array<[string, { version?: string }]>;
  const removedPackages = packageEntries
    .filter(([packagePath]) => /(?:^|\/)node_modules\/(?:mongoose|mongodb)$|(?:^|\/)node_modules\/@types\/mongoose$/i.test(packagePath))
    .map(([packagePath, details]) => `${packagePath}@${details.version ?? 'unknown'}`);

  assert.deepEqual(removedPackages, []);
});

test('production source has no MongoDB connection configuration', () => {
  const connectionSettings: string[] = [];
  const connectionSettingPattern = /\b(?:MONGO_URI|MONGODB_URI|MONGO_URL|MONGODB_URL|MONGO_CONNECTION_STRING)\b/i;

  for (const fileName of productionConfig.fileNames) {
    const contents = readFileSync(fileName, 'utf8');
    if (connectionSettingPattern.test(contents)) {
      connectionSettings.push(path.relative(backendRoot, fileName));
    }
  }

  assert.deepEqual(connectionSettings, []);
});

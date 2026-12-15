import { join } from 'node:path';

import ts from 'typescript';

const ROOT = join(__dirname, '../../../..');

/** The names a module exports by ES module rules, each with the declaration it resolves to. */
type ModuleExports = { names: Map<string, ts.Symbol>; ambiguous: string[] };

/**
 * The public surface of a package's entry point, by ES module rules, which the
 * bundled `.d.ts` follows: a name two `export *` re-exports provide with
 * different declarations is ambiguous and not exported at all, without an error
 * (the TypeScript checker keeps one of them instead).
 *
 * @param pkg The package folder under `packages/`: `node`, `client` or `react`
 * @param runtime The entry point's module, as imported: its keys are the values
 * @returns Every name, as `value Name` or `type Name`, sorted; and the ambiguous
 * names, at any depth of re-exports
 */
export function publicExports(pkg: string, runtime: object): { names: string[]; ambiguous: string[] } {
  const entry = join(ROOT, 'packages', pkg, 'src/index.ts');
  const program = ts.createProgram([entry], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
    types: [],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    baseUrl: ROOT,
    paths: {
      '@soniox/core': ['packages/core/src'],
      '@soniox/core/interactions-wire': ['packages/core/src/types/interactions-wire.ts'],
      '@soniox/client': ['packages/client/src'],
    },
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(entry);
  if (!source) throw new Error(`No source file ${entry}`);

  const target = (symbol: ts.Symbol): ts.Symbol =>
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const cache = new Map<ts.SourceFile, ModuleExports>();

  function exportsOf(file: ts.SourceFile): ModuleExports {
    const cached = cache.get(file);
    if (cached) return cached;
    const result: ModuleExports = { names: new Map(), ambiguous: [] };
    cache.set(file, result);
    const module = checker.getSymbolAtLocation(file);
    if (!module) return result;

    // Names this file exports itself: declared or re-exported by name here.
    for (const symbol of checker.getExportsOfModule(module)) {
      if (symbol.declarations?.some((declaration) => declaration.getSourceFile() === file)) {
        result.names.set(symbol.name, target(symbol));
      }
    }
    // Names of each `export *` and `export type *` (not `export * as ns`).
    const stars: Map<string, ts.Symbol>[] = [];
    for (const statement of file.statements) {
      if (!ts.isExportDeclaration(statement) || statement.exportClause || !statement.moduleSpecifier) continue;
      const declaration = checker.getSymbolAtLocation(statement.moduleSpecifier)?.valueDeclaration;
      if (!declaration || !ts.isSourceFile(declaration)) continue;
      const inner = exportsOf(declaration);
      result.ambiguous.push(...inner.ambiguous);
      stars.push(inner.names);
    }
    const fromStars = new Map<string, ts.Symbol | null>();
    for (const names of stars) {
      for (const [name, symbol] of names) {
        if (name === 'default' || result.names.has(name)) continue;
        const seen = fromStars.get(name);
        fromStars.set(name, seen === undefined || seen === symbol ? symbol : null);
      }
    }
    for (const [name, symbol] of fromStars) {
      if (symbol) result.names.set(name, symbol);
      else result.ambiguous.push(`${name} (${file.fileName.slice(ROOT.length + 1)})`);
    }
    return result;
  }

  const { names, ambiguous } = exportsOf(source);
  const values = new Set(Object.keys(runtime));
  return {
    names: [...names.keys()]
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((name) => `${values.has(name) ? 'value' : 'type'} ${name}`),
    ambiguous: [...new Set(ambiguous)].sort(),
  };
}

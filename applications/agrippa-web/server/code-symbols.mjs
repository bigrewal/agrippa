import syntax from '@vscode/tree-sitter-wasm';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

const { Parser, Language } = syntax;
const wasm = dirname(createRequire(import.meta.url).resolve('@vscode/tree-sitter-wasm'));
const languages = {
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'tsx',
  '.py': 'python', '.pyi': 'python', '.go': 'go', '.rs': 'rust', '.java': 'java',
  '.cs': 'c-sharp', '.c': 'cpp', '.h': 'cpp', '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp',
};
const namedDeclarations = new Set([
  'function_declaration', 'generator_function_declaration', 'class_declaration', 'abstract_class_declaration',
  'interface_declaration', 'enum_declaration', 'type_alias_declaration', 'method_definition', 'variable_declarator',
  'function_definition', 'class_definition', 'method_declaration', 'constructor_declaration', 'record_declaration',
  'type_spec', 'type_alias', 'function_item', 'struct_item', 'enum_item', 'union_item', 'trait_item',
  'type_item', 'mod_item', 'const_item', 'static_item', 'namespace_declaration', 'struct_declaration',
  'property_declaration', 'class_specifier', 'struct_specifier', 'enum_specifier', 'namespace_definition',
]);
const parsers = new Map();
let initialized;
export const symbolFileLimit = 192 * 1024;

export function symbolLanguage(path) {
  return languages[extname(path).toLowerCase()];
}

function parserFor(language) {
  if (!parsers.has(language)) {
    initialized ??= Parser.init();
    parsers.set(language, initialized.then(async () => {
      const parser = new Parser();
      parser.setLanguage(await Language.load(join(wasm, `tree-sitter-${language}.wasm`)));
      return parser;
    }));
  }
  return parsers.get(language);
}

function declarationName(node, language) {
  const name = node.childForFieldName('name');
  if (name || language !== 'cpp' || node.type !== 'function_definition') return name;
  let declarator = node.childForFieldName('declarator');
  while (declarator && !['identifier', 'field_identifier', 'qualified_identifier', 'destructor_name'].includes(declarator.type)) {
    declarator = declarator.childForFieldName('declarator');
  }
  return declarator;
}

export async function extractCodeSymbols(language, contents) {
  if (contents.includes(0)) return [];
  const parser = await parserFor(language);
  const deadline = performance.now() + 75;
  const tree = parser.parse(contents.toString('utf8'), null, { progressCallback: () => performance.now() > deadline });
  if (!tree) {
    parser.reset();
    return [];
  }
  const symbols = [];
  const cursor = tree.walk();
  try {
    do {
      if (namedDeclarations.has(cursor.nodeType)) {
        const name = declarationName(cursor.currentNode, language);
        if (name && name.endIndex - name.startIndex <= 140 && /^[\p{L}\p{N}_$~.:]+$/u.test(name.text)) {
          symbols.push({ name: name.text, line: name.startPosition.row + 1 });
          if (symbols.length >= 400) break;
        }
      }
      if (cursor.gotoFirstChild()) continue;
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) return symbols;
      }
    } while (performance.now() <= deadline);
    return symbols;
  } finally {
    cursor.delete();
    tree.delete();
  }
}

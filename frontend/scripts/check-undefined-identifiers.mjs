import { readdir, readFile } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';
import traverseModule from '@babel/traverse';

const traverse = traverseModule.default || traverseModule;
const root = resolve(fileURLToPath(new URL('../src/', import.meta.url)));
const globals = new Set([
  'Array', 'ArrayBuffer', 'BigInt', 'Boolean', 'Date', 'Error', 'EvalError', 'Float32Array', 'Float64Array',
  'Infinity', 'Int16Array', 'Int32Array', 'Int8Array', 'Intl', 'JSON', 'Map', 'Math', 'NaN', 'Number',
  'Object', 'Promise', 'RangeError', 'ReferenceError', 'Reflect', 'RegExp', 'Set', 'String', 'Symbol',
  'SyntaxError', 'TypeError', 'Uint16Array', 'Uint32Array', 'Uint8Array', 'Uint8ClampedArray', 'URL',
  'URLSearchParams', 'WeakMap', 'WeakSet', 'WebAssembly', 'arguments', 'clearInterval', 'clearTimeout',
  'console', 'crypto', 'document', 'fetch', 'globalThis', 'location', 'localStorage', 'navigator', 'performance',
  'queueMicrotask', 'requestAnimationFrame', 'sessionStorage', 'setInterval', 'setTimeout', 'structuredClone',
  'window', 'undefined', 'alert', 'btoa', 'atob', 'Blob', 'File', 'FormData', 'Headers', 'Request', 'Response',
  'AbortController', 'DOMException', 'Event', 'TextDecoder', 'TextEncoder', 'URL', 'MutationObserver',
]);
const files = [];

async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await collect(path);
    else if (/\.(?:js|jsx)$/.test(entry.name)) files.push(path);
  }
}

await collect(root);
const failures = [];
for (const filename of files) {
  const source = await readFile(filename, 'utf8');
  const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
  const reportIfUnbound = (name, path, kind) => {
    if (!path.scope.hasBinding(name) && !globals.has(name)) {
      failures.push(`${relative(resolve(root, '..'), filename).split(sep).join('/')}:${path.node.loc?.start.line || 1} ${kind} ${name} is not defined`);
    }
  };
  traverse(ast, {
    ReferencedIdentifier(path) {
      reportIfUnbound(path.node.name, path, 'identifier');
    },
    JSXOpeningElement(path) {
      let name = path.node.name;
      while (name?.type === 'JSXMemberExpression') name = name.object;
      if (name?.type === 'JSXIdentifier' && /^[A-Z]/.test(name.name)) reportIfUnbound(name.name, path, 'JSX component');
    },
  });
}

if (failures.length) {
  process.stderr.write(`${failures.join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`PASS: checked undefined JavaScript identifiers and JSX components in ${files.length} frontend source files.\n`);
}

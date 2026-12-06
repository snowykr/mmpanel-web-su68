import ts from 'typescript';

// Every module specifier of a TS/TSX/JS source, from TypeScript's own
// pre-processor: static and type-only imports, side-effect imports, re-exports
// and dynamic imports, with comments anywhere between the keyword and the string.
export const importSpecifiers = text =>
  ts.preProcessFile(text, true, true).importedFiles.map(file => file.fileName);

const { pathToFileURL } = require('node:url');
const transformer = require('ts-jest').default.createTransformer({
  tsconfig: { allowJs: true },
});

// Preserve Fontkit's real Node trie-file loading when Jest runs as CommonJS.
// TypeScript lowers exports but leaves import.meta.url in the emitted CJS.
module.exports = {
  process(source, filename, options) {
    return transformer.process(
      source.replace(/\bimport\.meta\.url\b/g, JSON.stringify(pathToFileURL(filename).href)),
      filename,
      options,
    );
  },
};

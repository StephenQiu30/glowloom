import {registerHooks} from 'node:module';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const distSrcRoot = fileURLToPath(new URL('../dist/src/', import.meta.url));

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const resolvedUrl = pathToFileURL(
        path.join(distSrcRoot, specifier.slice(2)),
      ).href;
      return nextResolve(resolvedUrl, context);
    }
    return nextResolve(specifier, context);
  },
});

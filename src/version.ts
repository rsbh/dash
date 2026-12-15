// Imported, not read from disk: the bundle and the standalone binaries carry
// the version in them (a compiled binary has no package.json beside it).
import manifest from '../package.json' with { type: 'json' };

export const version: string = manifest.version;

/**
 * Core barrel: manifest validation, state, lock, config, paths, version.
 * CLI and platform layers import from here (architecture section 2.2).
 */

export * from './types.js';
export * from './errors.js';
export * from './paths.js';
export * from './atomic.js';
export * from './version.js';
export * from './id.js';
export * from './config.js';
export * from './state.js';
export * from './lock.js';
export * from './manifest.js';

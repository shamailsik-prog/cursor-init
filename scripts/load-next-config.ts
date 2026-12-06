/**
 * Static import of next.config.ts so the build gate runs in a child process.
 * scripts/check-functions-base-url-build.ts spawns this file. A computed
 * import() is not allowed outside functions/ (FA-F18-036).
 */
import "../next.config.ts"

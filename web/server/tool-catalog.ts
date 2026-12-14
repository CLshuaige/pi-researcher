/**
 * `GET /studioapi/tools` and the pi `/tools` command share one implementation.
 * Kept as a re-export so existing server imports stay stable.
 */
export * from '../../package/extensions/catalog/core.ts';

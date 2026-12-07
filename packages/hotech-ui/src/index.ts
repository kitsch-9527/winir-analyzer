/**
 * @hotech/ui: shared component library for HotEC plugins.
 *
 * Canonical PluginAPI interface + standalone implementation + hooks.
 * The host app consumes this package directly; no duplicate copies.
 */

// API
export {
  OPERATOR_COMMANDS,
  OPERATOR_EVENTS,
} from "./api/plugin-api";
export type {
  PluginAPI,
  LoadResult,
  QueryParams,
  QueryResult,
  ColumnDef,
  ProgressEvent,
  DialogOptions,
  SaveDialogOptions,
} from "./api/plugin-api";

// Hooks
export { usePluginAPI, createPluginAPI, injectPluginAPI } from "./hooks/use-plugin-api";

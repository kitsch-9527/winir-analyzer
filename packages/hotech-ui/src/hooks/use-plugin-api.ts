/**
 * usePluginAPI hook: provides the PluginAPI instance.
 *
 * Creates the API once and caches it.
 * Uses the host-injected API if available, otherwise creates a standalone API.
 */

import { useRef } from "react";
import type {
  DialogOptions,
  LoadResult,
  PluginAPI,
  ProgressEvent,
  QueryParams,
  QueryResult,
  SaveDialogOptions,
} from "../api/plugin-api";
import { OPERATOR_COMMANDS, OPERATOR_EVENTS } from "../api/plugin-api";

/**
 * Create a PluginAPI instance.
 *
 * Automatically detects the mode:
 * - If window.__HOTECH_PLUGIN_API__ exists → plugin mode
 * - Otherwise → standalone mode (direct Tauri invoke)
 */
export function createPluginAPI(): PluginAPI {
  if (typeof window !== "undefined" && window.__HOTECH_PLUGIN_API__) {
    return window.__HOTECH_PLUGIN_API__;
  }
  return createStandalonePluginAPI();
}

/**
 * Inject PluginAPI into the window (called by the host).
 */
export function injectPluginAPI(api: PluginAPI) {
  window.__HOTECH_PLUGIN_API__ = api;
}

/**
 * Create a standalone PluginAPI that uses direct Tauri invoke.
 */
function createStandalonePluginAPI(): PluginAPI {
  // Lazy import to avoid issues in non-Tauri environments
  let invoke: ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null = null;
  let listen: ((event: string, handler: (event: { payload: unknown }) => void) => Promise<() => void>) | null = null;
  // 用 Tauri 的真实函数签名（而不是把参数宽化成 `unknown`），否则赋值处类型不成立：
  // `unknown` 参数不可赋值给 `OpenDialogOptions`（参数逆变）。
  let open: typeof import("@tauri-apps/plugin-dialog").open | null = null;
  let save: typeof import("@tauri-apps/plugin-dialog").save | null = null;

  async function ensureTauri() {
    if (!invoke) {
      const core = await import("@tauri-apps/api/core");
      invoke = core.invoke;
    }
  }

  async function ensureDialog() {
    if (!open) {
      const dialog = await import("@tauri-apps/plugin-dialog");
      open = dialog.open;
      save = dialog.save;
    }
  }

  async function ensureEvent() {
    if (!listen) {
      const event = await import("@tauri-apps/api/event");
      listen = event.listen;
    }
  }

  return {
    mode: "standalone",

    loadFile: async (path: string, reportRoot: string): Promise<LoadResult> => {
      await ensureTauri();
      return invoke!(OPERATOR_COMMANDS.loadFile, { path, reportRoot }) as Promise<LoadResult>;
    },

    query: async (sessionId: string, params: QueryParams): Promise<QueryResult> => {
      await ensureTauri();
      return invoke!(OPERATOR_COMMANDS.query, { sessionId, params }) as Promise<QueryResult>;
    },

    onProgress: (callback: (event: ProgressEvent) => void): (() => void) => {
      let cancelled = false;
      let unsubscribe: (() => void) | null = null;

      ensureEvent().then(() => {
        if (cancelled) return;
        listen!(OPERATOR_EVENTS.progress, (event) => {
          if (!cancelled) callback(event.payload as ProgressEvent);
        }).then((fn) => {
          if (cancelled) {
            // Subscribed after unmount: release immediately.
            fn();
          } else {
            unsubscribe = fn;
          }
        });
      });

      return () => {
        cancelled = true;
        if (unsubscribe) unsubscribe();
      };
    },

    showDialog: async (options?: DialogOptions): Promise<string | null> => {
      await ensureDialog();
      const selected = await open!(options);
      // PluginAPI 契约是单选（string | null）；多选时取首个，避免把数组当路径返回。
      return typeof selected === "string" ? selected : (selected?.[0] ?? null);
    },

    showSaveDialog: async (options?: SaveDialogOptions): Promise<string | null> => {
      await ensureDialog();
      return save!(options);
    },
  };
}

/**
 * Get the PluginAPI instance.
 *
 * The API is created once and cached for the lifetime of the component.
 * In plugin mode, it uses the host-injected API.
 * In standalone mode, it creates a local API with direct Tauri invoke.
 */
export function usePluginAPI(): PluginAPI {
  const apiRef = useRef<PluginAPI>();
  if (!apiRef.current) {
    apiRef.current = createPluginAPI();
  }
  return apiRef.current;
}

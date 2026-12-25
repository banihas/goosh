/** Minimal Chrome MV3 surface used by the extension (no @types/chrome dependency). */

interface ChromeStorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

interface ChromeTab {
  id?: number;
  url?: string;
  title?: string;
}

interface ScriptInjectionTarget {
  tabId: number;
  allFrames?: boolean;
}

interface ScriptInjection {
  target: ScriptInjectionTarget;
  files?: string[];
  func?: (...args: never[]) => unknown;
  args?: unknown[];
}

interface ScriptInjectionResult {
  result?: unknown;
}

declare const chrome: {
  storage: {
    sync: ChromeStorageArea;
    local: ChromeStorageArea;
  };
  tabs: {
    query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<ChromeTab[]>;
    create(createProperties: { url?: string; active?: boolean }): Promise<ChromeTab>;
  };
  scripting: {
    executeScript(injection: ScriptInjection): Promise<ScriptInjectionResult[]>;
  };
  runtime: {
    openOptionsPage(): Promise<void> | void;
    lastError?: { message?: string };
  };
};

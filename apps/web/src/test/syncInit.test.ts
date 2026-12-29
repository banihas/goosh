import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as SyncConfigModule from '../lib/sync/config';

const EMPTY_CONFIG = {
  url: '',
  anonKey: '',
  configured: false,
  hostedCloud: false,
  askSelfHosted: false,
};
const configState = vi.hoisted(() => ({
  current: {
    url: '',
    anonKey: '',
    configured: false,
    hostedCloud: false,
    askSelfHosted: false,
  },
}));

vi.mock('../lib/sync/config', async (importOriginal) => {
  const actual = await importOriginal<typeof SyncConfigModule>();
  return {
    ...actual,
    getSupabaseConfig: () => configState.current,
  };
});

import { useAppStore } from '../state/store';

const initial = useAppStore.getState();

afterEach(() => {
  configState.current = { ...EMPTY_CONFIG };
  vi.restoreAllMocks();
  useAppStore.setState(initial, true);
});

describe('initSync setup failures', () => {
  it('stops loading and surfaces an error when client setup throws', async () => {
    // Quoted Vercel env values produce a malformed URL that makes createClient
    // throw synchronously during auth state subscription setup.
    configState.current = {
      url: '"https://quoted.supabase.co"',
      anonKey: '"anon-key"',
      configured: true,
      hostedCloud: true,
      askSelfHosted: false,
    };
    useAppStore.setState({
      syncUi: {
        ...initial.syncUi,
        configured: true,
        hostedCloud: true,
        loading: true,
        error: null,
      },
    });
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    await expect(useAppStore.getState().initSync()).resolves.toBeUndefined();

    expect(useAppStore.getState().syncUi).toMatchObject({
      loading: false,
      signedIn: false,
    });
    expect(useAppStore.getState().syncUi.error).toBeTruthy();
    expect(errorSpy).toHaveBeenCalled();
  });
});

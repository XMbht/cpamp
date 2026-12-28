import type * as ReactDomModule from 'react-dom';
import { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('react-dom', async () => {
  const actual = await vi.importActual<typeof ReactDomModule>('react-dom');
  return {
    ...actual,
    createPortal: (children: unknown) => children,
  };
});

import type { GovernanceApi, PoolView, PolicyView } from '../governanceApi';
import type { FullWebCredential, PublicApiClient } from '../publicApi';
import { PolicyEditorDrawer } from './PolicyEditorDrawer';
import { SharedQuotaPoolsPanel } from './SharedQuotaPoolsPanel';
import { setFullWebLanguage } from '../../i18n/fullweb';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  const children = (node as { children?: unknown[] }).children;
  return Array.isArray(children) ? children.map(textOf).join('') : '';
}


const credential: FullWebCredential = { kind: 'admin', value: 'test-admin' };

function makeGovernanceApi(overrides: Partial<GovernanceApi> = {}): GovernanceApi {
  return {
    credential,
    getStatus: vi.fn(),
    listPolicies: vi.fn(async () => []),
    getPolicy: vi.fn(),
    listPolicyBindings: vi.fn(),
    createPolicy: vi.fn(async () => ({}) as PolicyView),
    updatePolicy: vi.fn(async () => ({}) as PolicyView),
    setPolicyState: vi.fn(),
    deletePolicy: vi.fn(),
    pauseKey: vi.fn(),
    resumeKey: vi.fn(),
    setKeyExpiry: vi.fn(),
    bindKeyPolicy: vi.fn(),
    unbindKeyPolicy: vi.fn(),
    getKeyEffectivePolicy: vi.fn(),
    getGlobalConfig: vi.fn(),
    updateGlobalConfig: vi.fn(),
    listPools: vi.fn(async () => [] as PoolView[]),
    getPool: vi.fn(),
    createPool: vi.fn(async () => ({}) as PoolView),
    updatePool: vi.fn(async () => ({}) as PoolView),
    setPoolState: vi.fn(),
    deletePool: vi.fn(),
    addPoolMember: vi.fn(),
    removePoolMember: vi.fn(),
    bumpRestoreEpoch: vi.fn(),
    ...overrides,
  } as GovernanceApi;
}

describe('Discard exit animation safety with real Drawer', () => {
  let renderer: ReactTestRenderer | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    setFullWebLanguage('en');
  });

  afterEach(async () => {
    if (renderer) {
      await act(async () => {
        renderer!.unmount();
      });
    }
    renderer = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps PolicyEditorDrawer in disabled discard state during the 280ms Drawer close animation and ignores submit', async () => {
    const createPolicy = vi.fn(async () => ({}) as PolicyView);
    const api = makeGovernanceApi({ createPolicy });

    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <PolicyEditorDrawer
          open={open}
          mode="create"
          api={api}
          lang="en"
          readOnly={false}
          onClose={() => setOpen(false)}
          onSaved={vi.fn()}
        />
      );
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Make a valid draft that WOULD pass validation if submitted.
    await act(async () => {
      renderer!.root
        .findByProps({ 'data-testid': 'policy-name-input' })
        .props.onChange({ target: { value: 'Valid discarded policy' } });
    });
    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': 'policy-rule-add' }).props.onClick();
    });
    await act(async () => {
      renderer!.root
        .findByProps({ 'data-testid': 'policy-rule-limit-0' })
        .props.onChange({ target: { value: '100' } });
    });

    // Trigger discard confirmation via Cancel button.
    const cancelBtn = renderer!.root
      .findAllByType('button')
      .find((btn) => textOf(btn).trim() === 'Cancel')!;
    await act(async () => {
      cancelBtn.props.onClick();
    });
    expect(
      renderer!.root.findAllByProps({ 'data-testid': 'policy-discard-subview' })
    ).toHaveLength(1);

    // Confirm discard: Drawer enters its 280ms closing phase (still mounted in DOM!).
    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': 'policy-discard-confirm' }).props.onClick();
    });
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(100);
    });

    // Mid-exit: footer MUST NOT morph back into the Save submit button, discard button must be disabled,
    // and even a direct form submit event must be rejected.
    expect(renderer!.root.findAllByProps({ 'data-testid': 'policy-editor-save' })).toHaveLength(0);
    expect(
      renderer!.root.findByProps({ 'data-testid': 'policy-discard-confirm' }).props.disabled
    ).toBe(true);
    await act(async () => {
      renderer!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(createPolicy).not.toHaveBeenCalled();

    // After the 280ms exit completes, the real Drawer unmounts cleanly.
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(
      renderer!.root.findAllByProps({ 'data-testid': 'policy-editor-drawer' })
    ).toHaveLength(0);
  });

  it('keeps SharedQuotaPoolsPanel editor in disabled discard state during the 280ms Drawer close animation and ignores submit', async () => {
    const createPool = vi.fn(async () => ({}) as PoolView);
    const api = makeGovernanceApi({ createPool });
    const client = {
      credential,
      get: vi.fn(async () => ({ keys: [] })),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    } as unknown as PublicApiClient;

    await act(async () => {
      renderer = create(
        <SharedQuotaPoolsPanel
          api={api}
          client={client}
          lang="en"
          readOnly={false}
          onNavigateToKey={vi.fn()}
          onDataChanged={vi.fn()}
        />
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': 'pool-create-btn' }).props.onClick();
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Fill a valid pool draft that would succeed if accidentally submitted.
    await act(async () => {
      renderer!.root
        .findByProps({ 'data-testid': 'pool-name-input' })
        .props.onChange({ target: { value: 'Valid discarded pool' } });
    });
    await act(async () => {
      renderer!.root
        .findByProps({ 'data-testid': 'pool-rule-limit-0' })
        .props.onChange({ target: { value: '500' } });
    });

    // Trigger discard subview via Cancel button, then confirm discard.
    const cancelBtn = renderer!.root
      .findAllByType('button')
      .find((btn) => textOf(btn).trim() === 'Cancel')!;
    await act(async () => {
      cancelBtn.props.onClick();
    });
    expect(renderer!.root.findAllByProps({ 'data-testid': 'pool-discard-subview' })).toHaveLength(
      1
    );

    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': 'pool-discard-confirm' }).props.onClick();
    });
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(100);
    });

    // Mid-exit: footer stays on disabled discard buttons (never flips to pool-editor-save)
    // and form submission is ignored.
    expect(renderer!.root.findAllByProps({ 'data-testid': 'pool-editor-save' })).toHaveLength(0);
    expect(
      renderer!.root.findByProps({ 'data-testid': 'pool-discard-confirm' }).props.disabled
    ).toBe(true);
    await act(async () => {
      renderer!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(createPool).not.toHaveBeenCalled();

    // Finish the 280ms Drawer close animation cleanly.
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(renderer!.root.findAllByProps({ 'data-testid': 'pool-editor-drawer' })).toHaveLength(0);
  });

  it('blocks keyboard submit during a Drawer-initiated Escape close on a valid clean PolicyEditorDrawer preset', async () => {
    const createPolicy = vi.fn(async () => ({}) as PolicyView);
    const api = makeGovernanceApi({ createPolicy });
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    vi.stubGlobal('document', {
      documentElement: { style: {}, scrollTop: 0, clientWidth: 1280 },
      body: { style: {}, classList: { add: vi.fn(), remove: vi.fn() } },
      activeElement: null,
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
    });
    vi.stubGlobal('window', {
      scrollY: 0,
      pageYOffset: 0,
      innerWidth: 1280,
      scrollTo: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <PolicyEditorDrawer
          open={open}
          mode="create"
          api={api}
          lang="en"
          readOnly={false}
          onClose={() => setOpen(false)}
          onSaved={vi.fn()}
        />
      );
    }

    await act(async () => {
      renderer = create(<Harness />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Apply a valid preset so the form is valid yet clean (dirty === false).
    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': 'policy-preset-trial' }).props.onClick();
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Drawer-initiated close via Escape: parent `open` remains true for 280ms while phase === 'closing'.
    const escEvent = { key: 'Escape', defaultPrevented: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    await act(async () => {
      for (const fn of listeners.get('keydown') ?? []) fn(escEvent);
    });
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(100);
    });

    // Mid-exit: Enter is intercepted by Drawer AND form.onSubmit is blocked by closingRef.
    const enterEvent = { key: 'Enter', defaultPrevented: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    await act(async () => {
      for (const fn of listeners.get('keydown') ?? []) fn(enterEvent);
    });
    expect(enterEvent.preventDefault).toHaveBeenCalled();
    await act(async () => {
      renderer!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(createPolicy).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(renderer!.root.findAllByProps({ 'data-testid': 'policy-editor-drawer' })).toHaveLength(0);
  });

  it('blocks submit during a Drawer-initiated close on a clean valid SharedQuotaPoolsPanel edit', async () => {
    const existingPool: PoolView = {
      id: 'a'.repeat(32),
      name: 'Existing shared pool',
      revision: 2,
      state: 'active',
      rules: [
        {
          id: 'b'.repeat(32),
          metric: 'request',
          enforcement: 'soft',
          action: 'reject',
          durability: 'none',
          limitValue: 500,
          window: { kind: 'rolling', durationMs: 3_600_000 },
        },
      ],
      memberCount: 0,
      createdAtMs: 1000,
      updatedAtMs: 2000,
    };
    const updatePool = vi.fn(async () => existingPool);
    const api = makeGovernanceApi({
      listPools: vi.fn(async () => [existingPool]),
      getPool: vi.fn(async () => existingPool),
      updatePool,
    });
    const client = {
      credential,
      get: vi.fn(async () => ({ keys: [] })),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    } as unknown as PublicApiClient;
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    vi.stubGlobal('document', {
      documentElement: { style: {}, scrollTop: 0, clientWidth: 1280 },
      body: { style: {}, classList: { add: vi.fn(), remove: vi.fn() } },
      activeElement: null,
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners.get(type)?.delete(fn);
      },
    });
    vi.stubGlobal('window', {
      scrollY: 0,
      pageYOffset: 0,
      innerWidth: 1280,
      scrollTo: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    await act(async () => {
      renderer = create(
        <SharedQuotaPoolsPanel
          api={api}
          client={client}
          lang="en"
          readOnly={false}
          onNavigateToKey={vi.fn()}
          onDataChanged={vi.fn()}
        />
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      renderer!.root.findByProps({ 'data-testid': `pool-edit-${existingPool.id}` }).props.onClick();
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Clean valid edit drawer -> press Escape to trigger Drawer-initiated close.
    const escEvent = { key: 'Escape', defaultPrevented: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    await act(async () => {
      for (const fn of listeners.get('keydown') ?? []) fn(escEvent);
    });
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(100);
    });

    // Mid-exit while editorOpen is still true: Enter is prevented and submit is rejected.
    const enterEvent = { key: 'Enter', defaultPrevented: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    await act(async () => {
      for (const fn of listeners.get('keydown') ?? []) fn(enterEvent);
    });
    expect(enterEvent.preventDefault).toHaveBeenCalled();
    await act(async () => {
      renderer!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(updatePool).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(renderer!.root.findAllByProps({ 'data-testid': 'pool-editor-drawer' })).toHaveLength(0);
  });
});

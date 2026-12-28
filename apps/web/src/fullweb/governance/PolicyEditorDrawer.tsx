import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  DRAWER_WIDTH,
  DrawerActionFooter,
  DrawerBodyShell,
  DrawerEmptyBox,
  DrawerIdentityHeader,
  DrawerNotice,
  DrawerSectionCard,
  DrawerSubViewHeader,
  DrawerViewport,
  useDrawerSubViewEscape,
} from '@/components/common/WorkspaceDrawer';
import { Button } from '@/components/ui/Button';
import { Drawer } from '@/components/ui/Drawer';
import { Input } from '@/components/ui/Input';
import { IconInfo, IconShield, IconTriangleAlert } from '@/components/ui/icons';
import { governanceText as g } from '../../i18n/governanceWorkspace';
import {
  clonePolicyDraft,
  formatGovernanceError,
  type CreatePolicyRequest,
  type EndpointAccessView,
  type GovernanceApi,
  type IPAccessView,
  type ModelAccessView,
  type PolicyView,
  type ScheduleAccessView,
  type TrafficView,
} from '../governanceApi';
import { PublicApiError } from '../publicApi';
import {
  AccessRulesEditor,
  accessViewsToDraft,
  countConfiguredAccessRules,
  validateAndBuildAccessRules,
  type AccessRulesDraft,
} from './components/AccessRulesEditor';
import { CollapsibleSection } from './components/GovernanceStatusPrimitives';
import {
  QuotaRuleBuilder,
  quotaRuleViewToDraft,
  validateAndBuildQuotaRules,
  type QuotaRuleDraft,
} from './components/QuotaRuleBuilder';
import {
  PolicyTrafficAdvancedEditor,
  PolicyTrafficBasicEditor,
  countConfiguredAdvancedTraffic,
  policyTrafficViewToDraft,
  validateAndBuildPolicyTraffic,
  type PolicyTrafficDraft,
} from './components/TrafficLimitsEditor';
import { buildPolicyDiffSummary } from './governanceIntent';
import { getPolicyPresets, type PolicyPresetId } from './governancePresets';
import styles from './governance.module.scss';

export type PolicyEditorMode = 'create' | 'edit' | 'clone';

export interface PolicyEditorDrawerProps {
  open: boolean;
  mode: PolicyEditorMode;
  initialPolicy?: PolicyView | null;
  initialPresetId?: PolicyPresetId;
  api: GovernanceApi;
  lang: string;
  readOnly: boolean;
  onClose: () => void;
  onSaved: (policy: PolicyView) => void;
  onConflictReload?: () => void;
  onConflictResolved?: (fresh: PolicyView) => void;
}

type EditorSubView = 'form' | 'confirm_impact' | 'confirm_discard';
const MAX_POLICY_NAME_LENGTH = 128;
const ADVANCED_ERROR_KEYS: Record<string, true> = {
  modelAccess: true,
  ipAccess: true,
  endpointProtocols: true,
  endpointPaths: true,
  scheduleTimezone: true,
  scheduleWindows: true,
  queueMaxDepth: true,
  queueTimeoutSec: true,
  modelLimits: true,
};

function attachEditTrafficRuleIds(
  built: TrafficView,
  original: TrafficView | undefined
): TrafficView {
  if (!original) return built;
  return {
    ...built,
    ...(built.rpm !== undefined && original.rpmRuleId ? { rpmRuleId: original.rpmRuleId } : {}),
    ...(built.rps !== undefined && original.rpsRuleId ? { rpsRuleId: original.rpsRuleId } : {}),
    ...(built.maxConcurrent !== undefined && original.concurrencyRuleId
      ? { concurrencyRuleId: original.concurrencyRuleId }
      : {}),
    ...(built.maxWsConnections !== undefined && original.wsConnectionsRuleId
      ? { wsConnectionsRuleId: original.wsConnectionsRuleId }
      : {}),
    ...(built.maxRequestBodyBytes !== undefined && original.bodySizeRuleId
      ? { bodySizeRuleId: original.bodySizeRuleId }
      : {}),
  };
}

function withRuleId<T extends { ruleId?: string }>(
  next: T | undefined,
  originalRuleId: string | undefined
): T | undefined {
  if (!next) return undefined;
  return originalRuleId ? { ...next, ruleId: originalRuleId } : next;
}

interface InitialDraftValues {
  presetId: PolicyPresetId;
  name: string;
  rules: QuotaRuleDraft[];
  traffic: PolicyTrafficDraft;
  access: AccessRulesDraft;
  advancedOpen: boolean;
}

function serializePolicyEditorDraft(
  name: string,
  rules: QuotaRuleDraft[],
  traffic: PolicyTrafficDraft,
  access: AccessRulesDraft
): string {
  return JSON.stringify({
    name,
    rules: rules.map(({ key: _ruleKey, showModelSelector: _showModelSelector, ...rest }) => rest),
    traffic: {
      ...traffic,
      modelLimits: traffic.modelLimits.map(({ key: _modelKey, ...rest }) => rest),
    },
    access: {
      ...access,
      scheduleWindows: access.scheduleWindows.map(({ key: _winKey, ...rest }) => rest),
    },
  });
}

function createInitialValues(
  mode: PolicyEditorMode,
  initialPolicy: PolicyView | null | undefined,
  initialPresetId: PolicyPresetId | undefined,
  lang: string
): InitialDraftValues {
  if (mode === 'edit' && initialPolicy) {
    const traffic = policyTrafficViewToDraft(initialPolicy.traffic);
    const access = accessViewsToDraft(initialPolicy);
    return {
      presetId: 'blank',
      name: initialPolicy.name,
      rules: initialPolicy.rules.map((rule) => quotaRuleViewToDraft(rule, 'policy')),
      traffic,
      access,
      advancedOpen:
        countConfiguredAccessRules(access, true) > 0 || countConfiguredAdvancedTraffic(traffic) > 0,
    };
  }

  if (mode === 'clone' && initialPolicy) {
    const cloned = clonePolicyDraft(initialPolicy, g(lang, 'policyCloneSuffix'));
    const traffic = policyTrafficViewToDraft(cloned.traffic);
    const access = accessViewsToDraft(cloned);
    return {
      presetId: 'blank',
      name: cloned.name,
      rules: (cloned.rules ?? []).map((rule) => quotaRuleViewToDraft(rule, 'policy')),
      traffic,
      access,
      advancedOpen:
        countConfiguredAccessRules(access, true) > 0 || countConfiguredAdvancedTraffic(traffic) > 0,
    };
  }

  const presets = getPolicyPresets(lang);
  const chosen =
    presets.find((item) => item.id === (initialPresetId ?? 'blank')) ??
    presets[presets.length - 1];
  const traffic = policyTrafficViewToDraft(chosen.request.traffic);
  const access = accessViewsToDraft({
    modelAccess: chosen.request.modelAccess,
    ipAccess: chosen.request.ipAccess,
    endpointAccess: chosen.request.endpointAccess,
    scheduleAccess: chosen.request.scheduleAccess,
  });

  return {
    presetId: chosen.id,
    name: chosen.defaultName,
    rules: (chosen.request.rules ?? []).map((rule) => quotaRuleViewToDraft(rule, 'policy')),
    traffic,
    access,
    advancedOpen:
      countConfiguredAccessRules(access, true) > 0 || countConfiguredAdvancedTraffic(traffic) > 0,
  };
}

export function PolicyEditorDrawer({
  open,
  mode,
  initialPolicy,
  initialPresetId,
  api,
  lang,
  readOnly,
  onClose,
  onSaved,
  onConflictReload,
  onConflictResolved,
}: PolicyEditorDrawerProps) {
  const formId = useId();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const presets = useMemo(() => getPolicyPresets(lang), [lang]);

  const [selectedPresetId, setSelectedPresetId] = useState<PolicyPresetId>(
    initialPresetId ?? 'blank'
  );
  const [name, setName] = useState('');
  const [rules, setRules] = useState<QuotaRuleDraft[]>([]);
  const rulesRef = useRef(rules);
  rulesRef.current = rules;
  const [trafficDraft, setTrafficDraft] = useState<PolicyTrafficDraft>(() =>
    policyTrafficViewToDraft(undefined)
  );
  const trafficDraftRef = useRef(trafficDraft);
  trafficDraftRef.current = trafficDraft;
  const [accessDraft, setAccessDraft] = useState<AccessRulesDraft>(() => accessViewsToDraft({}));
  const accessDraftRef = useRef(accessDraft);
  accessDraftRef.current = accessDraft;
  const closingRef = useRef(false);
  const [baselineSerialized, setBaselineSerialized] = useState('');
  const [activeRevision, setActiveRevision] = useState<number | undefined>(
    initialPolicy?.revision
  );
  const [baselinePolicy, setBaselinePolicy] = useState<PolicyView | null>(initialPolicy ?? null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [conflictDetected, setConflictDetected] = useState(false);
  const conflictDetectedRef = useRef(conflictDetected);
  conflictDetectedRef.current = conflictDetected;
  const [reloadingConflict, setReloadingConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [subView, setSubView] = useState<EditorSubView>('form');
  const [pendingPayload, setPendingPayload] = useState<CreatePolicyRequest | null>(null);
  const [pendingPresetId, setPendingPresetId] = useState<PolicyPresetId | null>(null);
  const [draftGeneration, setDraftGeneration] = useState(0);
  const discardReturnFocusRef = useRef<HTMLElement | null>(null);
  const prevSubViewRef = useRef<'form' | 'confirm_impact' | 'confirm_discard'>('form');

  const initKeyRef = useRef<string | null>(null);
  const langRef = useRef(lang);
  const mountedRef = useRef(true);
  const reloadSeqRef = useRef(0);
  const activeSessionRef = useRef<{
    open: boolean;
    mode: PolicyEditorMode;
    policyId: string | null;
  }>({ open, mode, policyId: initialPolicy?.id ?? null });

  useEffect(() => {
    langRef.current = lang;
  }, [lang]);

  useEffect(() => {
    activeSessionRef.current = { open, mode, policyId: initialPolicy?.id ?? null };
  }, [open, mode, initialPolicy?.id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reloadSeqRef.current += 1;
    };
  }, []);
  const applyDraftValues = useCallback((initial: InitialDraftValues) => {
    setSelectedPresetId(initial.presetId);
    setName(initial.name);
    rulesRef.current = initial.rules;
    setRules(initial.rules);
    trafficDraftRef.current = initial.traffic;
    setTrafficDraft(initial.traffic);
    accessDraftRef.current = initial.access;
    closingRef.current = false;
    setAccessDraft(initial.access);
    setBaselineSerialized(
      serializePolicyEditorDraft(initial.name, initial.rules, initial.traffic, initial.access)
    );
    setAdvancedOpen(initial.advancedOpen);
    setErrors({});
    setSubmitError(null);
    setConflictDetected(false);
    setPendingPayload(null);
    setPendingPresetId(null);
    setSubView('form');
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
    setDraftGeneration((generation) => generation + 1);
  }, []);

  useEffect(() => {
    if (!open) {
      initKeyRef.current = null;
      reloadSeqRef.current += 1;
      setReloadingConflict(false);
      return;
    }
    const key = `${mode}:${initialPolicy?.id ?? ''}:${initialPresetId ?? 'blank'}`;
    if (initKeyRef.current === key) return;
    initKeyRef.current = key;
    reloadSeqRef.current += 1;
    setReloadingConflict(false);

    setBaselinePolicy(initialPolicy ?? null);
    applyDraftValues(createInitialValues(mode, initialPolicy, initialPresetId, langRef.current));
    setActiveRevision(mode === 'edit' ? initialPolicy?.revision : undefined);
  }, [open, mode, initialPolicy, initialPresetId, applyDraftValues]);
  const dirty = useMemo(() => {
    if (!open || !baselineSerialized) return false;
    return (
      serializePolicyEditorDraft(name, rules, trafficDraft, accessDraft) !== baselineSerialized
    );
  }, [open, baselineSerialized, name, rules, trafficDraft, accessDraft]);

  useDrawerSubViewEscape(
    open && (subView === 'confirm_impact' || subView === 'confirm_discard'),
    () => {
      setPendingPresetId(null);
      setSubView('form');
    },
    saving
  );

  const advancedCount =
    countConfiguredAccessRules(accessDraft, true) + countConfiguredAdvancedTraffic(trafficDraft);
  const advancedSummary =
    advancedCount > 0
      ? g(lang, 'uxAdvancedConfiguredCount', { count: advancedCount })
      : g(lang, 'uxAdvancedNotConfigured');
  const initKey = `${mode}:${initialPolicy?.id ?? ''}:${initialPresetId ?? 'blank'}:${selectedPresetId}:${draftGeneration}`;

  const commitPreset = (presetId: PolicyPresetId) => {
    const preset = presets.find((item) => item.id === presetId);
    if (!preset) return;

    const nextRules = (preset.request.rules ?? []).map((rule) =>
      quotaRuleViewToDraft(rule, 'policy')
    );
    const nextTraffic = policyTrafficViewToDraft(preset.request.traffic);
    const nextAccess = accessViewsToDraft({
      modelAccess: preset.request.modelAccess,
      ipAccess: preset.request.ipAccess,
      endpointAccess: preset.request.endpointAccess,
      scheduleAccess: preset.request.scheduleAccess,
    });

    setSelectedPresetId(preset.id);
    setName(preset.defaultName);
    rulesRef.current = nextRules;
    setRules(nextRules);
    trafficDraftRef.current = nextTraffic;
    setTrafficDraft(nextTraffic);
    accessDraftRef.current = nextAccess;
    setAccessDraft(nextAccess);
    setBaselineSerialized(
      serializePolicyEditorDraft(preset.defaultName, nextRules, nextTraffic, nextAccess)
    );
    setAdvancedOpen(
      countConfiguredAccessRules(nextAccess, true) > 0 ||
        countConfiguredAdvancedTraffic(nextTraffic) > 0
    );
    setErrors({});
    setSubmitError(null);
    setConflictDetected(false);
    setPendingPresetId(null);
    setSubView('form');
    setDraftGeneration((generation) => generation + 1);
  };

  const enterDiscardConfirm = (presetId: PolicyPresetId | null) => {
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const drawerRoot =
      typeof bodyRef.current?.closest === 'function'
        ? bodyRef.current.closest('[role="dialog"]')
        : null;
    if (
      activeEl &&
      activeEl !== document.body &&
      typeof (activeEl as HTMLElement).focus === 'function' &&
      (!drawerRoot || drawerRoot.contains(activeEl))
    ) {
      discardReturnFocusRef.current = activeEl as HTMLElement;
    } else {
      discardReturnFocusRef.current = null;
    }
    reloadSeqRef.current += 1;
    setReloadingConflict(false);
    setPendingPresetId(presetId);
    setSubView('confirm_discard');
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  };

  const applyPreset = (presetId: PolicyPresetId) => {
    if (readOnly || saving || presetId === selectedPresetId) return;
    if (dirty) {
      enterDiscardConfirm(presetId);
      return;
    }
    commitPreset(presetId);
  };

  useEffect(() => {
    const prevSubView = prevSubViewRef.current;
    prevSubViewRef.current = subView;
    if (!open) {
      discardReturnFocusRef.current = null;
      return;
    }
    if (typeof document === 'undefined') return;
    if (subView === 'confirm_discard' && prevSubView !== 'confirm_discard') {
      const keepBtn =
        typeof document.querySelector === 'function'
          ? document.querySelector<HTMLElement>('[data-testid="policy-discard-keep"]')
          : null;
      keepBtn?.focus?.();
    } else if (prevSubView === 'confirm_discard' && subView === 'form') {
      const prev = discardReturnFocusRef.current;
      discardReturnFocusRef.current = null;
      const canFocusPrev =
        prev &&
        prev.isConnected !== false &&
        typeof prev.focus === 'function' &&
        !('disabled' in prev && (prev as HTMLButtonElement).disabled);
      if (canFocusPrev) {
        prev.focus();
      } else {
        const fallback =
          typeof bodyRef.current?.querySelector === 'function'
            ? bodyRef.current.querySelector<HTMLElement>(
                'input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled)'
              )
            : null;
        fallback?.focus?.();
      }
    }
  }, [open, subView]);

  const handleRulesChange = useCallback((nextRules: QuotaRuleDraft[]) => {
    const prevRules = rulesRef.current;
    rulesRef.current = nextRules;
    setRules(nextRules);

    const prevByKey = new Map(prevRules.map((item) => [item.key, item]));
    const nextByKey = new Map(nextRules.map((item) => [item.key, item]));
    const touchedKeys = new Set<string>();
    for (const prevRule of prevRules) {
      if (!nextByKey.has(prevRule.key)) touchedKeys.add(prevRule.key);
    }
    for (const nextRule of nextRules) {
      const prevRule = prevByKey.get(nextRule.key);
      if (!prevRule || prevRule !== nextRule) touchedKeys.add(nextRule.key);
    }
    const lengthChanged = prevRules.length !== nextRules.length;
    if (!lengthChanged && touchedKeys.size === 0) return;

    setErrors((prev) => {
      let next: Record<string, string> | null = null;
      if (lengthChanged && '__rules' in prev) {
        next = { ...prev };
        delete next.__rules;
      }
      for (const key of Object.keys(prev)) {
        const sep = key.indexOf(':');
        if (sep <= 0) continue;
        const ruleKey = key.slice(0, sep);
        if (touchedKeys.has(ruleKey)) {
          if (!next) next = { ...prev };
          delete next[key];
        }
      }
      return next ?? prev;
    });
    if (!conflictDetectedRef.current) setSubmitError(null);
  }, []);

  const handleAccessChange = useCallback((nextAccess: AccessRulesDraft) => {
    const prevAccess = accessDraftRef.current;
    accessDraftRef.current = nextAccess;
    setAccessDraft(nextAccess);

    const keysToClear: string[] = [];
    if (
      prevAccess.modelMode !== nextAccess.modelMode ||
      prevAccess.models !== nextAccess.models ||
      prevAccess.denyReservedPrefixes !== nextAccess.denyReservedPrefixes
    ) {
      keysToClear.push('modelAccess');
    }
    if (prevAccess.ipMode !== nextAccess.ipMode || prevAccess.cidrsText !== nextAccess.cidrsText) {
      keysToClear.push('ipAccess');
    }
    if (
      prevAccess.endpointMode !== nextAccess.endpointMode ||
      prevAccess.protocols !== nextAccess.protocols
    ) {
      keysToClear.push('endpointProtocols', 'endpointPaths');
    }
    if (
      prevAccess.endpointsText !== nextAccess.endpointsText ||
      prevAccess.denyUngovernedSpecialPaths !== nextAccess.denyUngovernedSpecialPaths
    ) {
      keysToClear.push('endpointPaths');
    }
    if (
      prevAccess.scheduleMode !== nextAccess.scheduleMode ||
      prevAccess.scheduleTimezone !== nextAccess.scheduleTimezone ||
      prevAccess.scheduleCustomTimezone !== nextAccess.scheduleCustomTimezone
    ) {
      keysToClear.push('scheduleTimezone', 'scheduleWindows');
    }

    const touchedWindowKeys = new Set<string>();
    if (prevAccess.scheduleWindows !== nextAccess.scheduleWindows) {
      keysToClear.push('scheduleWindows');
      const prevWinByKey = new Map(prevAccess.scheduleWindows.map((win) => [win.key, win]));
      const nextWinByKey = new Map(nextAccess.scheduleWindows.map((win) => [win.key, win]));
      for (const prevWin of prevAccess.scheduleWindows) {
        if (!nextWinByKey.has(prevWin.key)) touchedWindowKeys.add(prevWin.key);
      }
      for (const nextWin of nextAccess.scheduleWindows) {
        const prevWin = prevWinByKey.get(nextWin.key);
        if (!prevWin || prevWin !== nextWin) touchedWindowKeys.add(nextWin.key);
      }
    }

    if (keysToClear.length === 0 && touchedWindowKeys.size === 0) return;

    setErrors((prev) => {
      let next: Record<string, string> | null = null;
      for (const key of keysToClear) {
        if (key in prev) {
          if (!next) next = { ...prev };
          delete next[key];
        }
      }
      if (touchedWindowKeys.size > 0) {
        for (const key of Object.keys(prev)) {
          if (!key.startsWith('scheduleWindow:')) continue;
          const winKey = key.slice('scheduleWindow:'.length).split(':')[0];
          if (touchedWindowKeys.has(winKey)) {
            if (!next) next = { ...prev };
            delete next[key];
          }
        }
      }
      return next ?? prev;
    });
    if (!conflictDetectedRef.current) setSubmitError(null);
  }, []);

  const handleTrafficChange = useCallback((nextDraft: PolicyTrafficDraft) => {
    const prevDraft = trafficDraftRef.current;
    trafficDraftRef.current = nextDraft;
    setTrafficDraft(nextDraft);

    const keysToClear: string[] = [];
    if (prevDraft.rpm !== nextDraft.rpm) keysToClear.push('rpm', 'burst');
    if (prevDraft.burst !== nextDraft.burst) keysToClear.push('burst');
    if (prevDraft.rps !== nextDraft.rps) keysToClear.push('rps', 'rpsBurst');
    if (prevDraft.rpsBurst !== nextDraft.rpsBurst) keysToClear.push('rpsBurst');
    if (prevDraft.maxConcurrent !== nextDraft.maxConcurrent) keysToClear.push('maxConcurrent');
    if (prevDraft.maxWsConnections !== nextDraft.maxWsConnections) {
      keysToClear.push('maxWsConnections');
    }
    if (
      prevDraft.bodyAmount !== nextDraft.bodyAmount ||
      prevDraft.bodyUnit !== nextDraft.bodyUnit
    ) {
      keysToClear.push('bodyAmount');
    }
    if (
      prevDraft.queueMaxDepth !== nextDraft.queueMaxDepth ||
      prevDraft.queueTimeoutSec !== nextDraft.queueTimeoutSec
    ) {
      keysToClear.push('queueMaxDepth', 'queueTimeoutSec');
    }

    const removedModelKeys = new Set<string>();
    if (prevDraft.modelLimits !== nextDraft.modelLimits) {
      keysToClear.push('modelLimits');
      const prevByKey = new Map(prevDraft.modelLimits.map((item) => [item.key, item]));
      const nextByKey = new Map(nextDraft.modelLimits.map((item) => [item.key, item]));
      for (const prevItem of prevDraft.modelLimits) {
        if (!nextByKey.has(prevItem.key)) removedModelKeys.add(prevItem.key);
      }
      for (const nextItem of nextDraft.modelLimits) {
        const prevItem = prevByKey.get(nextItem.key);
        if (!prevItem) continue;
        if (prevItem.model !== nextItem.model) keysToClear.push(`model:${nextItem.key}:model`);
        if (prevItem.rpm !== nextItem.rpm) {
          keysToClear.push(`model:${nextItem.key}:rpm`, `model:${nextItem.key}:burst`);
        }
        if (prevItem.burst !== nextItem.burst) keysToClear.push(`model:${nextItem.key}:burst`);
        if (prevItem.rps !== nextItem.rps) {
          keysToClear.push(
            `model:${nextItem.key}:rps`,
            `model:${nextItem.key}:rpsBurst`,
            `model:${nextItem.key}:rpm`
          );
        }
        if (prevItem.rpsBurst !== nextItem.rpsBurst) {
          keysToClear.push(`model:${nextItem.key}:rpsBurst`);
        }
        if (prevItem.maxConcurrent !== nextItem.maxConcurrent) {
          keysToClear.push(`model:${nextItem.key}:maxConcurrent`, `model:${nextItem.key}:rpm`);
        }
      }
    }

    if (keysToClear.length === 0 && removedModelKeys.size === 0) return;

    setErrors((prev) => {
      let next: Record<string, string> | null = null;
      for (const key of keysToClear) {
        if (key in prev) {
          if (!next) next = { ...prev };
          delete next[key];
        }
      }
      if (removedModelKeys.size > 0) {
        for (const key of Object.keys(prev)) {
          if (!key.startsWith('model:')) continue;
          const entryKey = key.slice('model:'.length).split(':')[0];
          if (removedModelKeys.has(entryKey)) {
            if (!next) next = { ...prev };
            delete next[key];
          }
        }
      }
      return next ?? prev;
    });
    if (!conflictDetectedRef.current) setSubmitError(null);
  }, []);

  const submitPayload = async (payload: CreatePolicyRequest) => {
    if (readOnly || saving || conflictDetected) return;
    setSaving(true);
    setSubmitError(null);
    try {
      let saved: PolicyView;
      if (mode === 'edit' && initialPolicy) {
        saved = await api.updatePolicy(initialPolicy.id, {
          ...payload,
          expectedRevision: activeRevision ?? initialPolicy.revision,
        });
      } else {
        saved = await api.createPolicy(payload);
      }
      onSaved(saved);
    } catch (err) {
      if (err instanceof PublicApiError && err.code === 'governance_revision_conflict') {
        setConflictDetected(true);
        setSubmitError(g(langRef.current, 'errorRevisionConflict'));
        onConflictReload?.();
      } else {
        setSubmitError(formatGovernanceError(err, langRef.current));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleConflictReload = async () => {
    if (!open || closingRef.current || saving || reloadingConflict) return;
    if (mode !== 'edit' || !initialPolicy) {
      setConflictDetected(false);
      setSubmitError(null);
      onConflictReload?.();
      return;
    }
    const targetId = initialPolicy.id;
    const seq = reloadSeqRef.current + 1;
    reloadSeqRef.current = seq;
    setReloadingConflict(true);
    try {
      const fresh = await api.getPolicy(targetId);
      if (
        !mountedRef.current ||
        reloadSeqRef.current !== seq ||
        !activeSessionRef.current.open ||
        activeSessionRef.current.mode !== 'edit' ||
        activeSessionRef.current.policyId !== targetId
      ) {
        return;
      }
      setBaselinePolicy(fresh);
      applyDraftValues(createInitialValues('edit', fresh, initialPresetId, langRef.current));
      setActiveRevision(fresh.revision);
      onConflictResolved?.(fresh);
    } catch (err) {
      if (
        !mountedRef.current ||
        reloadSeqRef.current !== seq ||
        !activeSessionRef.current.open ||
        activeSessionRef.current.mode !== 'edit' ||
        activeSessionRef.current.policyId !== targetId
      ) {
        return;
      }
      setSubmitError(formatGovernanceError(err, langRef.current));
      onConflictReload?.();
    } finally {
      if (mountedRef.current && reloadSeqRef.current === seq) setReloadingConflict(false);
    }
  };

  const handleValidateAndSubmit = (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!open || closingRef.current || readOnly || saving || conflictDetected || subView !== 'form') {
      return;
    }
    const mergedErrors: Record<string, string> = {};
    let firstError: string | undefined;
    const recordError = (key: string, message: string) => {
      mergedErrors[key] = message;
      if (!firstError) firstError = message;
    };

    const trimmedName = name.trim();
    if (!trimmedName) {
      recordError('name', g(lang, 'uxPolicyNameRequired'));
    } else if (trimmedName.length > MAX_POLICY_NAME_LENGTH) {
      recordError('name', g(lang, 'uxPolicyNameMaxLength', { max: MAX_POLICY_NAME_LENGTH }));
    }

    const ruleResult = validateAndBuildQuotaRules(rules, 'policy', lang);
    Object.assign(mergedErrors, ruleResult.errors);
    if (!firstError && ruleResult.firstError) firstError = ruleResult.firstError;

    const trafficResult = validateAndBuildPolicyTraffic(trafficDraft, lang);
    Object.assign(mergedErrors, trafficResult.errors);
    if (!firstError && trafficResult.firstError) firstError = trafficResult.firstError;

    const accessResult = validateAndBuildAccessRules(
      accessDraft,
      { includeModel: true, scope: 'policy' },
      lang
    );
    Object.assign(mergedErrors, accessResult.errors);
    if (!firstError && accessResult.firstError) firstError = accessResult.firstError;

    const hasRules = ruleResult.rules.length > 0;
    const hasTraffic = Boolean(trafficResult.traffic);
    const hasAccess = Boolean(
      accessResult.modelAccess ||
        accessResult.ipAccess ||
        accessResult.endpointAccess ||
        accessResult.scheduleAccess
    );

    if (!firstError && !hasRules && !hasTraffic && !hasAccess) {
      recordError('policy', g(lang, 'policyEmptyError'));
    }

    if (Object.keys(mergedErrors).length > 0) {
      setErrors(mergedErrors);
      setSubmitError(firstError ?? g(lang, 'errorInvalidRequestGeneric'));
      if (
        Object.keys(mergedErrors).some(
          (key) =>
            ADVANCED_ERROR_KEYS[key] ||
            key.startsWith('scheduleWindow:') ||
            key.startsWith('model:')
        )
      ) {
        setAdvancedOpen(true);
      }
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0;
      }
      return;
    }

    setErrors({});
    setSubmitError(null);

    const currentBaseline = baselinePolicy ?? initialPolicy ?? null;
    const isEdit = mode === 'edit' && Boolean(currentBaseline);
    const builtTraffic: TrafficView | undefined = trafficResult.traffic
      ? isEdit
        ? attachEditTrafficRuleIds(trafficResult.traffic, currentBaseline?.traffic)
        : trafficResult.traffic
      : undefined;
    const modelAccess: ModelAccessView | undefined = isEdit
      ? withRuleId(accessResult.modelAccess, currentBaseline?.modelAccess?.ruleId)
      : accessResult.modelAccess;
    const ipAccess: IPAccessView | undefined = isEdit
      ? withRuleId(accessResult.ipAccess, currentBaseline?.ipAccess?.ruleId)
      : accessResult.ipAccess;
    const endpointAccess: EndpointAccessView | undefined = isEdit
      ? withRuleId(accessResult.endpointAccess, currentBaseline?.endpointAccess?.ruleId)
      : accessResult.endpointAccess;
    const scheduleAccess: ScheduleAccessView | undefined = isEdit
      ? withRuleId(accessResult.scheduleAccess, currentBaseline?.scheduleAccess?.ruleId)
      : accessResult.scheduleAccess;
    const payload: CreatePolicyRequest = {
      name: trimmedName,
      // Policy-level enforcement/action are always observed/notify; soft/hard
      // and reject live exclusively on rules[]. The backend validator rejects
      // any other top-level combination with HTTP 400.
      enforcement: 'observed',
      action: 'notify',
      rules: ruleResult.rules,
      ...(builtTraffic ? { traffic: builtTraffic } : {}),
      ...(modelAccess ? { modelAccess } : {}),
      ...(ipAccess ? { ipAccess } : {}),
      ...(endpointAccess ? { endpointAccess } : {}),
      ...(scheduleAccess ? { scheduleAccess } : {}),
    };

    if (isEdit && currentBaseline && currentBaseline.boundKeyCount > 0) {
      setPendingPayload(payload);
      setSubView('confirm_impact');
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0;
      }
      return;
    }

    void submitPayload(payload);
  };

  const activeBaseline = baselinePolicy ?? initialPolicy ?? null;

  const diffRows = useMemo(() => {
    if (!activeBaseline || !pendingPayload) return [];
    return buildPolicyDiffSummary(activeBaseline, pendingPayload, lang);
  }, [activeBaseline, pendingPayload, lang]);

  const headerTitle =
    mode === 'edit'
      ? g(lang, 'editPolicyTitle')
      : mode === 'clone'
        ? g(lang, 'uxClonePolicyTitle')
        : g(lang, 'uxCreatePolicyCta');

  const headerMeta: string[] = [];
  if (mode === 'edit' && activeBaseline) {
    headerMeta.push(activeBaseline.name);
    if (activeBaseline.boundKeyCount > 0) {
      headerMeta.push(`${g(lang, 'boundKeys')}: ${activeBaseline.boundKeyCount}`);
    }
  } else if (mode === 'clone' && initialPolicy) {
    headerMeta.push(initialPolicy.name);
  }
  const handleClose = () => {
    if (saving) return;
    onClose();
  };

  const handleBeforeClose = () => {
    if (saving) return false;
    if (subView === 'confirm_discard') return false;
    if (dirty) {
      enterDiscardConfirm(null);
      return false;
    }
    closingRef.current = true;
    return true;
  };

  const requestClose = () => {
    if (saving) return;
    if (dirty) {
      enterDiscardConfirm(null);
      return;
    }
    closingRef.current = true;
    onClose();
  };

  const cancelDiscard = () => {
    setPendingPresetId(null);
    setSubView('form');
  };

  const confirmDiscard = () => {
    if (!open || saving) return;
    if (pendingPresetId) {
      commitPreset(pendingPresetId);
      return;
    }
    closingRef.current = true;
    setPendingPresetId(null);
    onClose();
  };

  const footer =
    subView === 'confirm_discard' ? (
      <DrawerActionFooter
        left={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving || !open}
            data-testid="policy-discard-keep"
            onClick={cancelDiscard}
          >
            {g(lang, 'uxDiscardKeepEditing')}
          </Button>
        }
        right={
          <Button
            type="button"
            variant="danger"
            size="sm"
            disabled={saving || !open}
            data-testid="policy-discard-confirm"
            onClick={confirmDiscard}
          >
            {pendingPresetId ? g(lang, 'uxDiscardPresetConfirm') : g(lang, 'uxDiscardConfirm')}
          </Button>
        }
      />
    ) : subView === 'confirm_impact' ? (
      <DrawerActionFooter
        left={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving || !open}
            onClick={() => setSubView('form')}
          >
            {g(lang, 'back')}
          </Button>
        }
        right={
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={saving}
            disabled={readOnly || conflictDetected || !pendingPayload || !open}
            data-testid="policy-impact-confirm"
            onClick={() => {
              if (open && pendingPayload) void submitPayload(pendingPayload);
            }}
          >
            {g(lang, 'confirm')}
          </Button>
        }
      />
    ) : (
      <DrawerActionFooter
        left={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving || !open}
            onClick={requestClose}
          >
            {g(lang, 'cancel')}
          </Button>
        }
        right={
          <Button
            type="submit"
            form={formId}
            variant="primary"
            size="sm"
            loading={saving}
            disabled={readOnly || conflictDetected || !open}
            data-testid="policy-editor-save"
          >
            {mode === 'edit' ? g(lang, 'save') : g(lang, 'create')}
          </Button>
        }
      />
    );

  return (
    <Drawer
      open={open}
      width={DRAWER_WIDTH.LG}
      onClose={handleClose}
      onBeforeClose={handleBeforeClose}
      closeDisabled={saving || subView === 'confirm_discard'}
      bodyRef={bodyRef}
      title={
        <DrawerIdentityHeader
          icon={<IconShield size={18} />}
          iconBoxed
          title={headerTitle}
          metaItems={headerMeta}
        />
      }
      footer={footer}
    >
      <DrawerBodyShell testId="policy-editor-drawer">
        <DrawerViewport>
          {subView === 'confirm_impact' && activeBaseline && pendingPayload ? (
            <div className={styles.subViewStack} data-testid="policy-impact-subview">
              <DrawerSubViewHeader
                backLabel={g(lang, 'back')}
                onBack={() => setSubView('form')}
                backDisabled={saving}
                title={g(lang, 'uxImpactSubViewTitle')}
              />

              <DrawerNotice
                tone="info"
                icon={<IconInfo size={16} />}
                title={g(lang, 'uxImpactAffectedKeys', { count: activeBaseline.boundKeyCount })}
              >
                {g(lang, 'uxImpactReassure')}
              </DrawerNotice>
              {conflictDetected ? (
                <DrawerNotice
                  tone="danger"
                  icon={<IconTriangleAlert size={16} />}
                  testId="policy-editor-conflict-notice"
                  action={
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={reloadingConflict}
                      data-testid="policy-editor-conflict-reload"
                      onClick={() => void handleConflictReload()}
                    >
                      {g(lang, 'refresh')}
                    </Button>
                  }
                >
                  {submitError ?? g(lang, 'errorRevisionConflict')}
                </DrawerNotice>
              ) : submitError ? (
                <DrawerNotice tone="danger" icon={<IconTriangleAlert size={16} />}>
                  {submitError}
                </DrawerNotice>
              ) : null}

              <DrawerSectionCard title={g(lang, 'impactTitle')}>
                {diffRows.length === 0 ? (
                  <DrawerEmptyBox>{g(lang, 'uxImpactNoChanges')}</DrawerEmptyBox>
                ) : (
                  <div className={styles.tableFlush}>
                    <table className={styles.diffTable} data-testid="policy-impact-diff">
                      <thead>
                        <tr>
                          <th>{g(lang, 'uxImpactSectionLabel')}</th>
                          <th>{g(lang, 'uxImpactBeforeLabel')}</th>
                          <th>{g(lang, 'uxImpactAfterLabel')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {diffRows.map((row) => (
                          <tr key={row.section}>
                            <td>{row.section}</td>
                            <td>{row.before}</td>
                            <td>{row.after}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </DrawerSectionCard>
            </div>
          ) : (
            <>
              {subView === 'confirm_discard' ? (
                <div className={styles.subViewStack} data-testid="policy-discard-subview">
                  <DrawerSubViewHeader
                    backLabel={g(lang, 'back')}
                    onBack={cancelDiscard}
                    backDisabled={saving || !open}
                    title={g(lang, 'uxDiscardEditorTitle')}
                  />
                  <DrawerNotice tone="warning" icon={<IconTriangleAlert size={16} />}>
                    {pendingPresetId
                      ? g(lang, 'uxDiscardPresetBody')
                      : g(lang, 'uxDiscardEditorBody')}
                  </DrawerNotice>
                </div>
              ) : null}
              <form
                id={formId}
                className={styles.subViewStack}
                hidden={subView === 'confirm_discard'}
                noValidate
                onSubmit={handleValidateAndSubmit}
              >
              {conflictDetected ? (
                <DrawerNotice
                  tone="danger"
                  icon={<IconTriangleAlert size={16} />}
                  testId="policy-editor-conflict-notice"
                  action={
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={reloadingConflict}
                      data-testid="policy-editor-conflict-reload"
                      onClick={() => void handleConflictReload()}
                    >
                      {g(lang, 'refresh')}
                    </Button>
                  }
                >
                  {submitError ?? g(lang, 'errorRevisionConflict')}
                </DrawerNotice>
              ) : submitError ? (
                <DrawerNotice
                  tone="danger"
                  icon={<IconTriangleAlert size={16} />}
                  testId="policy-editor-error-notice"
                >
                  {submitError}
                </DrawerNotice>
              ) : null}

              {mode === 'clone' ? (
                <DrawerNotice tone="info" icon={<IconInfo size={16} />}>
                  {g(lang, 'ruleIdRetiredNote')}
                </DrawerNotice>
              ) : null}

              {mode === 'create' ? (
                <DrawerSectionCard
                  title={g(lang, 'uxPresetsHeading')}
                  hint={g(lang, 'uxPresetsHint')}
                >
                  <div className={styles.presetGrid}>
                    {presets.map((preset) => {
                      const selected = selectedPresetId === preset.id;
                      const cardClass = [
                        styles.presetCard,
                        selected ? styles.presetCardSelected : '',
                      ]
                        .filter(Boolean)
                        .join(' ');
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={cardClass}
                          aria-pressed={selected}
                          disabled={readOnly || saving}
                          data-testid={`policy-preset-${preset.id}`}
                          onClick={() => applyPreset(preset.id)}
                        >
                          <span className={styles.presetCardTitle}>{preset.title}</span>
                          <span className={styles.presetCardDesc}>{preset.description}</span>
                        </button>
                      );
                    })}
                  </div>
                </DrawerSectionCard>
              ) : null}

              <DrawerSectionCard
                title={g(lang, 'uxSectionBasicTitle')}
                hint={g(lang, 'uxSectionBasicHint')}
              >
                <div className={styles.subViewStack}>
                  <Input
                    required
                    label={g(lang, 'policyName')}
                    placeholder={g(lang, 'policyNamePlaceholder')}
                    maxLength={MAX_POLICY_NAME_LENGTH}
                    value={name}
                    disabled={readOnly || saving || reloadingConflict}
                    error={errors.name}
                    data-testid="policy-name-input"
                    onChange={(event) => {
                      setName(event.target.value);
                      if (errors.name) {
                        setErrors((prev) => {
                          const next = { ...prev };
                          delete next.name;
                          return next;
                        });
                      }
                      if (!conflictDetectedRef.current) setSubmitError(null);
                    }}
                  />
                  <QuotaRuleBuilder
                    scope="policy"
                    rules={rules}
                    onChange={handleRulesChange}
                    disabled={readOnly || saving || reloadingConflict}
                    lang={lang}
                    errors={errors}
                    testIdPrefix="policy-rule"
                  />
                </div>
              </DrawerSectionCard>

              <DrawerSectionCard
                title={g(lang, 'policyFormTraffic')}
                hint={g(lang, 'uxSectionProtectionHint')}
              >
                <PolicyTrafficBasicEditor
                  draft={trafficDraft}
                  onChange={handleTrafficChange}
                  disabled={readOnly || saving || reloadingConflict}
                  lang={lang}
                  errors={errors}
                />
              </DrawerSectionCard>

              <CollapsibleSection
                title={g(lang, 'uxSectionAdvancedTitle')}
                summary={advancedSummary}
                open={advancedOpen}
                onToggle={() => setAdvancedOpen((prev) => !prev)}
                testId="policy-advanced-toggle"
              >
                <p className={styles.fieldHint}>{g(lang, 'uxSectionAdvancedHint')}</p>
                <AccessRulesEditor
                  draft={accessDraft}
                  onChange={handleAccessChange}
                  includeModel
                  scope="policy"
                  disabled={readOnly || saving || reloadingConflict}
                  lang={lang}
                  errors={errors}
                  testIdPrefix="policy-access"
                  resetKey={initKey}
                />
                <PolicyTrafficAdvancedEditor
                  draft={trafficDraft}
                  onChange={handleTrafficChange}
                  disabled={readOnly || saving || reloadingConflict}
                  lang={lang}
                  errors={errors}
                />
              </CollapsibleSection>
              </form>
            </>
          )}
        </DrawerViewport>
      </DrawerBodyShell>
    </Drawer>
  );
}

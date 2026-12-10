// Minimal app store — React context + reducer over the lab domain model. Holds
// the current user, projects, samples, and the append-only audit trail. The
// engine lives outside the store (created lazily per run).
import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState, type Dispatch, type ReactNode } from 'react';

import type { AuditEntry, Project, Sample, SampleStatus, User } from '@/domain/model';
import { cropSpectra, type SpectraDataset } from '@/domain/spectra';
import type { Evaluation, FittedModel, Metrics, OwnerRegressionReport, RunResult, SelectionPopulation } from '@/engine';
import { newId, nowIso } from '@/lib/ids';
import { loadState, saveState } from '@/lib/persist';
import type { RetainedImport } from '@/lib/ioImport';
import { applyReferenceDeltaToState, type ReferenceDelta } from '@/lib/referenceImport';
import { restoreProjectWorkspace, type ProjectWorkspace } from '@/lib/serverWorkspace';

/** The active fitted model for a project (produced by Calibrate, used by Predict). */
export interface StoredModel {
  model: FittedModel;
  engine: string;
  pipelineName: string;
  metrics: Metrics;
  ownerReport?: OwnerRegressionReport;
  population?: SelectionPopulation;
  selectedProfileId?: string;
  /** Exact imported host metadata, including reports and recorded failures. */
  sourceBundle?: Record<string, unknown>;
  /** Exact imported owner container, reused only for an explicitly consented export. */
  archiveBlob?: Blob;
  evaluation?: Evaluation;
  /** Imported evaluation claims are retained as provenance, not verified qualification. */
  evaluationDeclaredOnly?: boolean;
  /** training reference range (for extrapolation detection) */
  yRange: [number, number];
  nFeatures: number;
  createdAt: string;
}

/** The last calibration run for a project — kept so navigating away and back to
 *  Calibrate restores the leaderboard instead of forgetting it. */
export interface CalibrationState {
  results: { variantId: string; result: RunResult }[];
  selectedId: string | null;
  failures?: { label: string; reason: string; candidateIssues?: RunResult['candidateIssues'] }[];
}

export interface LabState {
  user: User;
  projects: Project[];
  samplesByProject: Record<string, Sample[]>;
  /** actual spectra (per repetition) for the dataset viewer + replicate explorer */
  spectraByProject: Record<string, SpectraDataset>;
  /** optional spectral-tail crop per project (wavelength window); applied uniformly
   *  to analysis AND calibration via useProjectSpectra so feature counts stay consistent */
  cropByProject: Record<string, { from: number | null; to: number | null }>;
  /** display-only preprocessing preview per project (none/snv/d1/d2/msc/std) — shown
   *  in Explore and Data-health so the tech sees the corrected spectra */
  previewPpByProject: Record<string, string>;
  /** replicate handling for calibration: keep every raw replicate as a row, or the
   *  per-sample mean (default) */
  repModeByProject: Record<string, 'mean' | 'raw'>;
  /** the deployed model per project — the real predictor Predict uses (ephemeral, not persisted) */
  modelByProject: Record<string, StoredModel>;
  /** the last calibration leaderboard per project (ephemeral, not persisted) */
  calibByProject: Record<string, CalibrationState>;
  audit: AuditEntry[];
  importsByProject: Record<string, RetainedImport>;
  initialImportDraftsByProject?: Record<string, RetainedImport>;
  /** `name` seeds the editable quick-drop project name; unrelated fields are untouched. */
  setupImportDraft: { projectId: string; record: RetainedImport; name?: string } | null;
}

export type LabAction =
  | { kind: 'restore_server_project'; snapshot: ProjectWorkspace; importedModel?: StoredModel }
  | { kind: 'create_project'; project: Project; samples: Sample[]; spectra?: SpectraDataset; retainedImport?: RetainedImport; importDraft?: RetainedImport }
  | { kind: 'import_initial_dataset'; projectId: string; samples: Sample[]; spectra: SpectraDataset; targetName: string | null; retainedImport: RetainedImport }
  | { kind: 'set_initial_import_draft'; projectId: string; record: RetainedImport }
  | { kind: 'set_setup_import_draft'; draft: LabState['setupImportDraft'] }
  | { kind: 'set_sample_status'; projectId: string; sampleIds: string[]; status: SampleStatus; justification?: string }
  | { kind: 'apply_reference_delta'; projectId: string; delta: ReferenceDelta }
  | { kind: 'set_crop'; projectId: string; from: number | null; to: number | null }
  | { kind: 'set_preview_pp'; projectId: string; pp: string }
  | { kind: 'set_rep_mode'; projectId: string; mode: 'mean' | 'raw' }
  | { kind: 'set_model'; projectId: string; model: StoredModel }
  | { kind: 'set_calibration'; projectId: string; calibration: CalibrationState }
  | { kind: 'audit'; entry: AuditEntry }
  | { kind: 'hydrate'; state: LabState };

function auditEntry(state: LabState, projectId: string, action: AuditEntry['action'], detail?: Record<string, unknown>, justification?: string): AuditEntry {
  return {
    id: newId('audit'),
    projectId,
    action,
    userId: state.user.id,
    role: state.user.role,
    at: nowIso(),
    ...(justification ? { justification } : {}),
    ...(detail ? { detail } : {}),
  };
}

export function canImportInitialDataset(state: LabState, projectId: string): boolean {
  const project = state.projects.find((item) => item.id === projectId);
  return !!project && !project.activeModelVersionId && !state.modelByProject[projectId]
    && !state.importsByProject[projectId] && !state.samplesByProject[projectId]?.length
    && !state.spectraByProject[projectId]?.samples.length;
}

function reducer(state: LabState, action: LabAction): LabState {
  switch (action.kind) {
    case 'restore_server_project':
      return restoreProjectWorkspace(state, action.snapshot, action.importedModel);
    case 'set_setup_import_draft':
      return { ...state, setupImportDraft: action.draft };
    case 'create_project': {
      const { project, importDraft } = action;
      if (state.projects.some((item) => item.id === project.id)) return state;
      return {
        ...state,
        projects: [...state.projects, project],
        ...(importDraft ? { initialImportDraftsByProject: { ...state.initialImportDraftsByProject, [project.id]: importDraft } } : {}),
        importsByProject: action.retainedImport
          ? { ...state.importsByProject, [action.project.id]: action.retainedImport }
          : state.importsByProject,
        setupImportDraft: state.setupImportDraft?.projectId === action.project.id ? null : state.setupImportDraft,
        samplesByProject: { ...state.samplesByProject, [action.project.id]: action.samples },
        spectraByProject: { ...state.spectraByProject, [action.project.id]: action.spectra ?? { axis: [], axisUnit: 'nm', samples: [] } },
        cropByProject: { ...state.cropByProject, [action.project.id]: { from: null, to: null } },
        previewPpByProject: { ...state.previewPpByProject, [action.project.id]: 'none' },
        repModeByProject: { ...state.repModeByProject, [action.project.id]: 'mean' },
        audit: [
          ...state.audit,
          auditEntry(state, action.project.id, 'project_created', { name: action.project.name }),
          ...(action.retainedImport ? [auditEntry(state, project.id, 'samples_imported', { count: action.samples.length })] : []),
        ],
      };
    }
    case 'set_initial_import_draft': {
      if (!canImportInitialDataset(state, action.projectId)) return state;
      const drafts = { ...state.initialImportDraftsByProject };
      if (action.record.files.length > 0) drafts[action.projectId] = action.record;
      else delete drafts[action.projectId];
      return { ...state, initialImportDraftsByProject: drafts };
    }
    case 'import_initial_dataset': {
      const { projectId, samples, spectra, targetName, retainedImport } = action;
      if (!canImportInitialDataset(state, projectId)) return state;
      const drafts = { ...state.initialImportDraftsByProject };
      delete drafts[projectId];
      return {
        ...state,
        projects: state.projects.map((project) => project.id !== projectId ? project : {
          ...project, updatedAt: nowIso(), method: { ...project.method, target: project.method.target || targetName || '' },
        }),
        importsByProject: { ...state.importsByProject, [projectId]: retainedImport },
        initialImportDraftsByProject: drafts,
        samplesByProject: { ...state.samplesByProject, [projectId]: samples },
        spectraByProject: { ...state.spectraByProject, [projectId]: spectra },
        audit: [...state.audit, auditEntry(state, projectId, 'samples_imported', { count: samples.length })],
      };
    }
    case 'set_sample_status': {
      const current = state.samplesByProject[action.projectId] ?? [];
      const existing = new Map(current.map((s) => [s.id, s.status]));
      // only touch ids that actually exist → no phantom audit entries
      const targetIds = action.sampleIds.filter((id) => existing.has(id));
      if (targetIds.length === 0) return state;
      const ids = new Set(targetIds);
      const next = current.map((s) => (ids.has(s.id) ? { ...s, status: action.status } : s));
      // record before → after per sample for an auditable trail
      const changes = targetIds.map((id) => ({ id, from: existing.get(id), to: action.status }));
      return {
        ...state,
        samplesByProject: { ...state.samplesByProject, [action.projectId]: next },
        audit: [
          ...state.audit,
          auditEntry(state, action.projectId, 'sample_status_changed', { changes }, action.justification),
        ],
      };
    }
    case 'apply_reference_delta':
      // Owner-keyed reference delta (exact Sample.id). The historical retained import is provenance
      // and is left untouched; model/calibration are dropped only when a value actually changed.
      return applyReferenceDeltaToState(state, action.projectId, action.delta,
        (detail) => auditEntry(state, action.projectId, 'reference_imported', detail));
    case 'set_crop': {
      // changing the spectral window changes the feature count → any deployed model /
      // calibration is now stale; drop them so Calibrate/Predict rebuild on the crop.
      const model = { ...state.modelByProject }; delete model[action.projectId];
      const calib = { ...state.calibByProject }; delete calib[action.projectId];
      return {
        ...state,
        cropByProject: { ...state.cropByProject, [action.projectId]: { from: action.from, to: action.to } },
        modelByProject: model,
        calibByProject: calib,
      };
    }
    case 'set_preview_pp':
      return { ...state, previewPpByProject: { ...state.previewPpByProject, [action.projectId]: action.pp } };
    case 'set_rep_mode': {
      // rep mode changes the training rows (mean vs every replicate) → drop any stale model
      const model = { ...state.modelByProject }; delete model[action.projectId];
      const calib = { ...state.calibByProject }; delete calib[action.projectId];
      return { ...state, repModeByProject: { ...state.repModeByProject, [action.projectId]: action.mode }, modelByProject: model, calibByProject: calib };
    }
    case 'set_model':
      return { ...state, modelByProject: { ...state.modelByProject, [action.projectId]: action.model } };
    case 'set_calibration':
      return { ...state, calibByProject: { ...state.calibByProject, [action.projectId]: action.calibration } };
    case 'audit':
      return { ...state, audit: [...state.audit, action.entry] };
    case 'hydrate':
      // Local IndexedDB stores project data; fitted handles and calibration objects stay memory-only.
      return { ...action.state, importsByProject: action.state.importsByProject ?? {}, setupImportDraft: action.state.setupImportDraft ?? null, modelByProject: {}, calibByProject: {}, cropByProject: action.state.cropByProject ?? {}, previewPpByProject: action.state.previewPpByProject ?? {}, repModeByProject: action.state.repModeByProject ?? {} };
    default:
      return state;
  }
}

const LabContext = createContext<{ state: LabState; dispatch: Dispatch<LabAction>; hydrated: boolean } | null>(null);

export function LabProvider({ initial, children }: { initial: LabState; children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, initial);
  const [hydrated, setHydrated] = useState(false);

  // On mount: replace the demo state with the persisted one (if any).
  useEffect(() => {
    let cancelled = false;
    loadState<LabState>().then((persisted) => {
      if (!cancelled && persisted && (persisted.projects?.length || persisted.setupImportDraft)) dispatch({ kind: 'hydrate', state: persisted });
      if (!cancelled) setHydrated(true);
    });
    return () => { cancelled = true; };
  }, []);

  // After hydration, auto-save on change (debounced). Never saves before the
  // load attempt, so it can't clobber persisted data with the demo state.
  useEffect(() => {
    if (!hydrated) return;
    // models + calibration runs are ephemeral (may hold WASM state) — persist
    // everything else; a fresh session rebuilds the model on demand in Predict.
    const t = setTimeout(() => { void saveState({ ...state, modelByProject: {}, calibByProject: {} }); }, 400);
    return () => clearTimeout(t);
  }, [state, hydrated]);

  // Flush the latest state when the tab is hidden / the page is being unloaded —
  // so a quick reload right after creating a big project (whose parse/render was
  // still blocking the debounced save) doesn't lose it.
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    const flush = () => { if (hydrated) void saveState({ ...latest.current, modelByProject: {}, calibByProject: {} }); };
    const onHidden = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHidden);
    return () => { window.removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', onHidden); };
  }, [hydrated]);

  const value = useMemo(() => ({ state, dispatch, hydrated }), [state, hydrated]);
  return <LabContext.Provider value={value}>{children}</LabContext.Provider>;
}

export function useLab() {
  const ctx = useContext(LabContext);
  if (!ctx) throw new Error('useLab must be used within a LabProvider');
  return ctx;
}

/** The project's spectra with its tail-crop applied — the SINGLE source every screen
 *  reads, so analysis, calibration and prediction all see the same feature axis. */
export function useProjectSpectra(projectId: string): SpectraDataset | undefined {
  const { state } = useLab();
  const full = state.spectraByProject[projectId];
  const crop = state.cropByProject[projectId];
  return useMemo(() => (full && crop ? cropSpectra(full, crop.from, crop.to) : full), [full, crop]);
}

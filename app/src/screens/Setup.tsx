import { useMemo, useState } from 'react';

import type { Project } from '@/domain/model';
import { newId, nowIso } from '@/lib/ids';
import { projectForLab } from '@/lib/ioImport';
import { canImportInitialDataset, useLab } from '@/store/store';
import { DatasetConfig, ImportBindings, useDatasetImport } from '@/ui/DatasetConfig';
import { Dropzone } from '@/ui/Dropzone';

// Project creation uses the same retained IO review as routine imports.
export function Setup({ onCancel, onCreated }: { onCancel: () => void; onCreated: (projectId: string) => void }) {
  const { state, dispatch } = useLab();
  const [id] = useState(() => state.setupImportDraft?.projectId ?? newId('p'));
  const [name, setName] = useState(() => state.setupImportDraft?.name ?? '');
  const upload = useDatasetImport(state.setupImportDraft?.record, (next) => {
    dispatch({ kind: 'set_setup_import_draft', draft: { projectId: id, record: next, name } });
  });
  const { record, current, readingFiles, pendingReads, fileReadFailed } = upload;
  const [analyte, setAnalyte] = useState('');
  const [unit, setUnit] = useState('%');
  const [matrix, setMatrix] = useState('');
  const [reference, setReference] = useState('HPLC');
  const [sop, setSop] = useState('SOP-v1');
  const [instrument, setInstrument] = useState('');
  const [budget, setBudget] = useState(15);
  const projection = useMemo(() => projectForLab(record, id, { retainTest: true }), [record, id]);
  const importsOnCreate = projection.ok && !fileReadFailed;
  const creationNotice = readingFiles ? 'Reading the selected files…'
    : fileReadFailed ? 'A file could not be read. You can retry the upload in the new project.'
    : record.files.length > 0 && !importsOnCreate
      ? 'The project will open with these files saved for review. Data can be imported once validation passes.'
      : null;

  function cancel() {
    upload.stop();
    dispatch({ kind: 'set_setup_import_draft', draft: null });
    onCancel();
  }

  function create() {
    if (pendingReads.current > 0) return;
    const dataset = current.current;
    const checked = fileReadFailed || dataset.files.length === 0 ? null : projectForLab(dataset, id, { retainTest: true });
    const projected = checked?.ok ? checked : null;
    const targetName = projected?.targetName ?? analyte;
    const project: Project = {
      id, name: name || `${targetName || 'Analyte'} — ${matrix || 'matrix'}`,
      method: { target: targetName, unit, basis: 'dry', matrix, referenceMethod: reference, sopVersion: sop, taskType: 'regression' },
      instrumentId: instrument || null, hplcBudget: budget,
      createdAt: nowIso(), updatedAt: nowIso(), activeModelVersionId: null,
    };
    upload.stop();
    dispatch({ kind: 'create_project', project, samples: projected?.samples ?? [],
      ...(projected ? { spectra: projected.spectra, retainedImport: dataset }
        : dataset.files.length > 0 ? { importDraft: dataset } : {}) });
    onCreated(id);
  }

  return <div className="mx-auto max-w-2xl p-6" data-testid="quali-setup-import">
    <h1 className="mb-1 font-display text-2xl font-semibold tracking-tight">New project</h1>
    <p className="mb-6 text-sm text-muted-foreground">Describe the analytical method. You can import spectra now or after creating the project.</p>
    <div className="space-y-4 card p-5">
      <Field label="Project name"><input className="input" value={name} onChange={(e) => {
        setName(e.target.value);
        dispatch({ kind: 'set_setup_import_draft', draft: { projectId: id, record: current.current, name: e.target.value } });
      }} placeholder="Protein — flour" /></Field>
      <Field label="What do you measure?"><input className="input" data-testid="io-analyte" value={analyte} onChange={(e) => setAnalyte(e.target.value)} placeholder="Protein" /></Field>
      {projection.ok && projection.targetName !== null && <p className="text-xs">Analytical target from IO: {projection.targetName}. The analyte description does not select data.</p>}
      <Field label="Unit"><input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} /></Field>
      <Field label="Matrix"><input className="input" value={matrix} onChange={(e) => setMatrix(e.target.value)} /></Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Reference method"><input className="input" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
        <Field label="SOP version"><input className="input" value={sop} onChange={(e) => setSop(e.target.value)} /></Field>
      </div>
      <Field label="NIRS instrument"><input className="input" value={instrument} onChange={(e) => setInstrument(e.target.value)} /></Field>
      <Field label={`Wet-chemistry budget: ${budget} samples`}>
        <input type="range" min={0} max={60} value={budget} onChange={(e) => setBudget(Number(e.target.value))} className="w-full" />
      </Field>
      <div className="border-t border-border pt-4">
        <div className="mb-2 text-sm font-medium">Dataset</div>
        <ProjectDatasetInput upload={upload} projection={projection} />
      </div>
    </div>
    <p id="project-creation-status" role="status" className="mt-4 text-sm text-muted-foreground">{creationNotice}</p>
    <div className="mt-2 flex items-center gap-3">
      <button type="button" className="btn-primary" data-testid="io-create-project" onClick={create}
        disabled={readingFiles}
        aria-describedby={creationNotice ? 'project-creation-status' : undefined}>
        {importsOnCreate && projection.retainedTestRows > 0 ? 'Create project from training samples' : 'Create project'}
      </button>
      <button type="button" className="btn-outline" onClick={cancel}>Cancel</button>
    </div>
  </div>;
}

export function InitialDatasetImport({ projectId }: { projectId: string }) {
  const { state, dispatch } = useLab();
  const upload = useDatasetImport(state.initialImportDraftsByProject?.[projectId], (record) => {
    dispatch({ kind: 'set_initial_import_draft', projectId, record });
  });
  const { record, current, readingFiles, pendingReads, fileReadFailed, setError } = upload;
  const projection = useMemo(() => projectForLab(record, projectId, { retainTest: true }), [record, projectId]);

  function apply() {
    if (pendingReads.current > 0 || fileReadFailed || !canImportInitialDataset(state, projectId)) return;
    const retainedImport = current.current;
    const projected = projectForLab(retainedImport, projectId, { retainTest: true });
    if (!projected.ok) { setError(projected.reasons.join(' ')); return; }
    dispatch({ kind: 'import_initial_dataset', projectId, samples: projected.samples, spectra: projected.spectra,
      targetName: projected.targetName, retainedImport });
  }

  return <section className="mx-auto max-w-2xl space-y-3">
    <h1 className="font-display text-2xl font-semibold">Import spectra</h1>
    <p className="text-sm text-muted-foreground">{record.files.length > 0
      ? 'Review the saved files to import the first dataset.'
      : 'This project is ready for its first dataset. Add reference values with the spectra or later.'}</p>
    <ProjectDatasetInput upload={upload} projection={projection} />
    <button type="button" className="btn-primary" onClick={apply}
      disabled={readingFiles || fileReadFailed || !projection.ok}
      aria-describedby={record.files.length > 0 ? 'io-create-status' : undefined}>Import dataset</button>
  </section>;
}

function ProjectDatasetInput({ upload, projection }: {
  upload: ReturnType<typeof useDatasetImport>;
  projection: ReturnType<typeof projectForLab>;
}) {
  const { record, readingFiles, error, notice, updateRecord, onFiles, removeFile } = upload;
  return <>
    <Dropzone onFiles={onFiles} multiple accept=".csv,.txt,.tsv" error={error || null} privacy
      title="Drop X (spectra), y (target) and metadata" hint="Drop files together or in successive batches. A same-name file replaces its previous binding." />
    {notice && <p className="mt-2 text-xs" role="status" data-testid="io-binding-notice">{notice}</p>}
    <ImportBindings record={record} onRemove={removeFile} />
    {(record.files.length > 0 || readingFiles) && <DatasetConfig record={record} onChange={updateRecord}
      readingFiles={readingFiles} projection={projection} projectSetup />}
  </>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1 block text-sm font-medium">{label}</span>{children}</label>;
}

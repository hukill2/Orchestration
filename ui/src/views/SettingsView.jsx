import React from 'react';

const SOURCE_GROUP_STATUS_STYLES = {
  active: 'border-emerald-700/40 bg-emerald-950/10 text-emerald-200',
  missing: 'border-amber-700/40 bg-amber-950/10 text-amber-200',
  invalid: 'border-rose-700/40 bg-rose-950/10 text-rose-200',
  unsupported: 'border-rose-700/40 bg-rose-950/10 text-rose-200',
  pending: 'border-slate-700 bg-slate-950/50 text-slate-300'
};

function SourceChip({ tone = 'slate', children }) {
  const toneClasses =
    tone === 'emerald'
      ? 'bg-emerald-500/10 text-emerald-200'
      : tone === 'rose'
      ? 'bg-rose-500/10 text-rose-200'
      : 'bg-slate-800 text-slate-300';
  return <span className={`rounded-full px-2 py-1 text-[10px] ${toneClasses}`}>{children}</span>;
}

function SourceInputList({
  title,
  items,
  emptyState,
  inputValue,
  onInputChange,
  inputPlaceholder,
  pickerRef,
  onOpenPicker,
  onPick,
  addLabel,
  pickerLabel,
  directoryPicker = false,
  onAdd,
  onRemove
}) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-3">
      <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">{title}</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          value={inputValue}
          onChange={onInputChange}
          placeholder={inputPlaceholder}
          className="min-w-0 flex-1 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
        />
        <button
          type="button"
          onClick={onAdd}
          className="rounded-full border border-cyan-500 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-cyan-200 transition hover:bg-cyan-500/20"
        >
          {addLabel}
        </button>
        <button
          type="button"
          onClick={onOpenPicker}
          className="rounded-full border border-slate-700 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-slate-200 transition hover:border-cyan-400/70 hover:text-cyan-200"
        >
          {pickerLabel}
        </button>
      </div>
      <input
        ref={pickerRef}
        type="file"
        multiple={directoryPicker}
        webkitdirectory={directoryPicker ? '' : undefined}
        directory={directoryPicker ? '' : undefined}
        className="hidden"
        onChange={onPick}
      />
      <div className="mt-3 flex flex-wrap gap-2">
        {items.length > 0 ? (
          items.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900/70 px-3 py-1 text-[11px] text-slate-300"
            >
              <span className="max-w-[8rem] sm:max-w-[20rem] break-words">{item}</span>
              <button
                type="button"
                onClick={() => onRemove(item)}
                className="text-slate-400 transition hover:text-rose-300"
                aria-label={`Remove ${item}`}
              >
                Remove
              </button>
            </span>
          ))
        ) : (
          <p className="text-[11px] text-slate-500">{emptyState}</p>
        )}
      </div>
    </div>
  );
}

export default function SettingsView({
  statusInfo,
  activeProjectLabel,
  activeProjectSlug,
  projectRootPath,
  sourceDirectory,
  onSourceDirectoryChange,
  directoryPickerRef,
  onDirectoryPick,
  onOpenDirectoryPicker,
  onSaveSourceDirectory,
  directorySaving,
  directoryDirty,
  directoryError,
  onRefreshSourceInventory,
  sourceInventoryPath,
  sourceInventoryLoading,
  sourceInventoryError,
  sourceInventoryMessage,
  sourceInventoryGroups,
  preferencesSaving,
  preferencesError,
  sourcePreferences,
  modelRouting,
  onModelRoutingChange,
  onSaveModelRouting,
  modelRoutingSaving,
  modelRoutingError,
  sourceInventory,
  extraSourceDirectories,
  extraSourceFiles,
  extraSourceDirectoryInput,
  onExtraSourceDirectoryInputChange,
  extraDirectoryPickerRef,
  onOpenExtraDirectoryPicker,
  onExtraDirectoryPick,
  onAddExtraSourceDirectory,
  onRemoveExtraSourceDirectory,
  extraSourceFileInput,
  onExtraSourceFileInputChange,
  extraFilePickerRef,
  onOpenExtraFilePicker,
  onExtraFilePick,
  onAddExtraSourceFile,
  onRemoveExtraSourceFile,
  isEntryPinned,
  isEntryExcluded,
  onPinEntry,
  onExcludeEntry,
  liveTrialActions,
  selectedLiveTrialConfig,
  liveTrialActionId,
  onLiveTrialActionChange,
  liveTrialTargetAgent,
  onLiveTrialTargetAgentChange,
  liveTrialTaskId,
  onLiveTrialTaskIdChange,
  liveTrialPinnedInput,
  onLiveTrialPinnedInputChange,
  liveTrialExcludedInput,
  onLiveTrialExcludedInputChange,
  liveTrialOperatorNote,
  onLiveTrialOperatorNoteChange,
  liveTrialApprovalComment,
  onLiveTrialApprovalCommentChange,
  liveTrialApproved,
  onLiveTrialApprovedChange,
  onLiveTrialPreview,
  onLiveTrialExecute,
  liveTrialLoading,
  liveTrialError,
  liveTrialPreview,
  liveTrialResult,
  mode,
  onModeToggle,
  modeUpdating,
  instructions,
  onInstructionsChange,
  remoteToken,
  onRemoteTokenChange,
  remoteStatus,
  remoteError
}) {
  const mainSourcePath = statusInfo?.memorySummary?.sourceDirectory || sourceDirectory || 'Not set';
  const groupCount = sourceInventoryGroups?.length ?? 0;
  const [collapsedSections, setCollapsedSections] = React.useState({
    source: false,
    routing: true,
    live: true,
    controls: true,
    remote: true
  });

  const toggleSection = (key) =>
    setCollapsedSections((current) => ({
      ...current,
      [key]: !current[key]
    }));

  return (
    <>
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Settings</h3>
        <p className="mt-2 text-[11px] text-slate-500">
          Configure the active project, source-of-truth inputs, advanced execution tools, orchestrator
          mode, and remote access here.
        </p>
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Source of truth</h3>
            <p className="mt-1 text-xs text-slate-500">
              Keep the project root, primary source directory, extra folders, and extra files
              explicit so operators can see exactly what context feeds the active project.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onRefreshSourceInventory}
              className="rounded-full border border-slate-700 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-slate-200 transition hover:border-cyan-400/70 hover:text-cyan-200"
            >
              Refresh inventory
            </button>
            <button
              type="button"
              onClick={() => toggleSection('source')}
              aria-expanded={!collapsedSections.source}
              className="rounded-full border border-slate-700 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-slate-200 transition hover:border-emerald-400/70 hover:text-emerald-200"
            >
              {collapsedSections.source ? 'Expand' : 'Minimize'}
            </button>
          </div>
        </div>

        {!collapsedSections.source && (
          <>
        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-3">
            <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">Active project</p>
            <p className="mt-2 text-sm text-white">{activeProjectLabel || 'No project selected'}</p>
            <p className="mt-1 text-[11px] text-slate-500">
              Slug: {activeProjectSlug || 'unassigned'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-3">
            <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">
              Main project directory
            </p>
            <p className="mt-2 text-sm text-white">{projectRootPath || 'Not set'}</p>
            <p className="mt-1 text-[11px] text-slate-500">
              This is the project root selected at project creation time.
            </p>
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/40 p-3">
          <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">
            Project source directory
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            This is the primary source directory. The orchestrator reads it as source of truth and
            does not upload or copy files.
          </p>
          <label className="mt-3 flex flex-col gap-1 text-xs text-slate-400">
            Current path
            <input
              value={sourceDirectory}
              onChange={onSourceDirectoryChange}
                placeholder="Enter the project source directory"
              className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
            />
          </label>
          <p className="mt-2 text-[11px] text-slate-500">Current path: {mainSourcePath}</p>
          <input
            ref={directoryPickerRef}
            type="file"
            multiple
            webkitdirectory=""
            directory=""
            className="hidden"
            onChange={onDirectoryPick}
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={onOpenDirectoryPicker}
              className="rounded-full border border-slate-700 px-4 py-2 text-xs uppercase tracking-[0.4em] text-slate-200 transition hover:border-cyan-400/70 hover:text-cyan-200"
            >
              Select directory
            </button>
            <button
              type="button"
              onClick={onSaveSourceDirectory}
              disabled={directorySaving || !directoryDirty}
              className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.4em] text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-50"
            >
              {directorySaving ? 'Saving...' : 'Save source directory'}
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <SourceInputList
            title="Extra source folders"
            items={extraSourceDirectories}
            emptyState="No extra source folders configured."
            inputValue={extraSourceDirectoryInput}
            onInputChange={onExtraSourceDirectoryInputChange}
            inputPlaceholder="Enter another folder path"
            pickerRef={extraDirectoryPickerRef}
            onOpenPicker={onOpenExtraDirectoryPicker}
            onPick={onExtraDirectoryPick}
            addLabel="Add folder"
            pickerLabel="Pick folder"
            directoryPicker
            onAdd={onAddExtraSourceDirectory}
            onRemove={onRemoveExtraSourceDirectory}
          />
          <SourceInputList
            title="Extra source files"
            items={extraSourceFiles}
            emptyState="No extra source files configured."
            inputValue={extraSourceFileInput}
            onInputChange={onExtraSourceFileInputChange}
            inputPlaceholder="Enter an additional file path"
            pickerRef={extraFilePickerRef}
            onOpenPicker={onOpenExtraFilePicker}
            onPick={onExtraFilePick}
            addLabel="Add file"
            pickerLabel="Pick file"
            onAdd={onAddExtraSourceFile}
            onRemove={onRemoveExtraSourceFile}
          />
        </div>

        {directoryError && <p className="mt-3 text-[11px] text-rose-300">{directoryError}</p>}

        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <SourceChip>Main project directory</SourceChip>
            <SourceChip>Primary source directory</SourceChip>
            <SourceChip>Extra source folders</SourceChip>
            <SourceChip>Extra source files</SourceChip>
          </div>
          <p className="mt-2 text-[11px] text-slate-500">
            Inventory and bounded source packaging use the primary source directory plus any extra
            folders/files listed above. Duplicate files are deduped before packaging.
          </p>
        </div>

        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/40 p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">
                Source directory inventory
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Resolved primary path: {sourceInventoryPath || 'unavailable'}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Active inputs: {groupCount}
              </p>
            </div>
          </div>
          {sourceInventoryLoading && (
            <p className="mt-2 text-[11px] text-slate-400">Loading source inventory...</p>
          )}
          {!sourceInventoryLoading && sourceInventoryError && (
            <p className="mt-2 text-[11px] text-rose-300">{sourceInventoryError}</p>
          )}
          {!sourceInventoryLoading && !sourceInventoryError && sourceInventoryMessage && (
            <p className="mt-2 text-[11px] text-slate-400">{sourceInventoryMessage}</p>
          )}
          {!sourceInventoryLoading && preferencesSaving && (
            <p className="mt-2 text-[11px] text-slate-400">Updating source preferences...</p>
          )}
          {!sourceInventoryLoading && preferencesError && (
            <p className="mt-2 text-[11px] text-rose-300">{preferencesError}</p>
          )}
          {(sourcePreferences.pinned.length > 0 || sourcePreferences.excluded.length > 0) && (
            <div className="mt-2 flex flex-wrap gap-2">
              {sourcePreferences.pinned.length > 0 && (
                <SourceChip tone="emerald">
                  Pinned: {sourcePreferences.pinned.join(', ')}
                </SourceChip>
              )}
              {sourcePreferences.excluded.length > 0 && (
                <SourceChip tone="rose">
                  Excluded: {sourcePreferences.excluded.join(', ')}
                </SourceChip>
              )}
            </div>
          )}
          {!sourceInventoryLoading && sourceInventory.length === 0 && !sourceInventoryError && !sourceInventoryMessage && (
            <p className="mt-2 text-[11px] text-slate-500">No files or folders found.</p>
          )}
          {!sourceInventoryLoading &&
            (!sourceInventoryGroups || sourceInventoryGroups.length === 0) &&
            sourceInventory.length > 0 && (
              <ul className="mt-3 max-h-56 space-y-2 overflow-y-auto rounded-lg border border-slate-800/70 bg-slate-950/60 p-2 text-[11px] text-slate-300">
                {sourceInventory.map((entry) => {
                  const pinned = isEntryPinned(entry);
                  const excluded = isEntryExcluded(entry);
                  return (
                    <li
                      key={`${entry.type}-${entry.displayPath || entry.name}`}
                      className="rounded-lg border border-slate-800/60 px-3 py-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-[12px] text-slate-100">{entry.displayPath || entry.name}</p>
                          <p className="mt-1 text-[10px] uppercase tracking-[0.2em] text-slate-500">
                            {entry.type}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          <button
                            type="button"
                            onClick={() => onPinEntry(entry)}
                            aria-label={`${pinned ? 'Unpin' : 'Pin'} ${entry.displayPath || entry.name}`}
                            disabled={preferencesSaving}
                            className="rounded-full border border-slate-700 px-2 py-1 text-[9px] uppercase tracking-[0.4em] text-slate-300 transition hover:border-emerald-400/70 hover:text-emerald-200 disabled:opacity-40"
                          >
                            {pinned ? 'Unpin' : 'Pin'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onExcludeEntry(entry)}
                            aria-label={`${excluded ? 'Include' : 'Exclude'} ${entry.displayPath || entry.name}`}
                            disabled={preferencesSaving}
                            className="rounded-full border border-slate-700 px-2 py-1 text-[9px] uppercase tracking-[0.4em] text-slate-300 transition hover:border-rose-400/70 hover:text-rose-200 disabled:opacity-40"
                          >
                            {excluded ? 'Include' : 'Exclude'}
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          {!sourceInventoryLoading && sourceInventoryGroups?.length > 0 && (
            <div className="mt-3 space-y-3">
              {sourceInventoryGroups.map((group) => {
                const groupStatusClass =
                  SOURCE_GROUP_STATUS_STYLES[group.status] || SOURCE_GROUP_STATUS_STYLES.pending;
                return (
                  <div
                    key={group.id}
                    className={`rounded-xl border p-3 ${groupStatusClass}`}
                  >
                    <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
                      <div>
                        <p className="text-sm text-white">{group.label}</p>
                        <p className="mt-1 text-[11px] text-slate-400">
                          {group.rawPath || 'No source path configured'}
                        </p>
                        <p className="mt-1 text-[11px] text-slate-500">
                          Status: {group.status}
                          {group.error ? ` | ${group.error}` : ''}
                        </p>
                      </div>
                      <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                        {group.type}
                      </span>
                    </div>
                    {group.items?.length > 0 && (
                      <ul className="mt-3 max-h-56 space-y-2 overflow-y-auto rounded-lg border border-slate-800/70 bg-slate-950/60 p-2 text-[11px] text-slate-300">
                        {group.items.map((entry) => {
                          const pinned = isEntryPinned(entry);
                          const excluded = isEntryExcluded(entry);
                          return (
                            <li
                              key={`${group.id}-${entry.path || entry.displayPath || entry.name}`}
                              className="rounded-lg border border-slate-800/60 px-3 py-2"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <p className="text-[12px] text-slate-100">
                                    {entry.displayPath || entry.name}
                                  </p>
                                  <p className="mt-1 text-[10px] uppercase tracking-[0.2em] text-slate-500">
                                    {entry.type}
                                  </p>
                                </div>
                                <div className="flex flex-wrap gap-1">
                                  <button
                                    type="button"
                                    onClick={() => onPinEntry(entry)}
                                    aria-label={`${pinned ? 'Unpin' : 'Pin'} ${entry.displayPath || entry.name}`}
                                    disabled={preferencesSaving}
                                    className="rounded-full border border-slate-700 px-2 py-1 text-[9px] uppercase tracking-[0.4em] text-slate-300 transition hover:border-emerald-400/70 hover:text-emerald-200 disabled:opacity-40"
                                  >
                                    {pinned ? 'Unpin' : 'Pin'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onExcludeEntry(entry)}
                                    aria-label={`${excluded ? 'Include' : 'Exclude'} ${entry.displayPath || entry.name}`}
                                    disabled={preferencesSaving}
                                    className="rounded-full border border-slate-700 px-2 py-1 text-[9px] uppercase tracking-[0.4em] text-slate-300 transition hover:border-rose-400/70 hover:text-rose-200 disabled:opacity-40"
                                  >
                                    {excluded ? 'Include' : 'Exclude'}
                                  </button>
                                </div>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
          </>
        )}
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Model routing policy</h3>
            <p className="mt-1 text-xs text-slate-500">
              Mini-first routing with explicit escalation targets. Changes persist in project memory.
            </p>
          </div>
          <button
            type="button"
            onClick={() => toggleSection('routing')}
            aria-expanded={!collapsedSections.routing}
            className="rounded-full border border-slate-700 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-slate-200 transition hover:border-emerald-400/70 hover:text-emerald-200"
          >
            {collapsedSections.routing ? 'Expand' : 'Minimize'}
          </button>
        </div>
        {!collapsedSections.routing && (
          <>
            <div className="mt-4 grid gap-3 lg:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                Cheap/default model
                <input
                  value={modelRouting.cheapModel}
                  onChange={(event) => onModelRoutingChange('cheapModel', event.target.value)}
                  placeholder="claude-sonnet-4-6"
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                Claude planner model
                <input
                  value={modelRouting.plannerDefaultModel}
                  onChange={(event) => onModelRoutingChange('plannerDefaultModel', event.target.value)}
                  placeholder="claude-sonnet-4-6"
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                Claude Code executor model
                <input
                  value={modelRouting.codexDefaultModel}
                  onChange={(event) => onModelRoutingChange('codexDefaultModel', event.target.value)}
                  placeholder="claude-sonnet-4-6"
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                Escalation model
                <input
                  value={modelRouting.escalationModel}
                  onChange={(event) => onModelRoutingChange('escalationModel', event.target.value)}
                  placeholder="claude-opus-4-6"
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                Escalation cap
                <input
                  type="number"
                  min="0"
                  value={modelRouting.escalationCap}
                  onChange={(event) => onModelRoutingChange('escalationCap', event.target.value)}
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                />
              </label>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onSaveModelRouting}
                disabled={modelRoutingSaving}
                className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-50"
              >
                {modelRoutingSaving ? 'Saving...' : 'Save model routing'}
              </button>
            </div>
            {modelRoutingError && <p className="mt-2 text-[11px] text-rose-300">{modelRoutingError}</p>}
          </>
        )}
      </section>

      <section className="rounded-2xl border border-cyan-900/50 bg-slate-900/70 p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm uppercase tracking-[0.3em] text-cyan-200">
              Advanced execution tools
            </h3>
            <span className="rounded-full border border-cyan-500/60 bg-cyan-500/10 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-cyan-200">
              secondary
            </span>
          </div>
          <button
            type="button"
            onClick={() => toggleSection('live')}
            aria-expanded={!collapsedSections.live}
            className="rounded-full border border-slate-700 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-slate-200 transition hover:border-emerald-400/70 hover:text-emerald-200"
          >
            {collapsedSections.live ? 'Expand' : 'Minimize'}
          </button>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          Keep this collapsed unless you are debugging direct provider-backed execution outside the main workflow.
        </p>
        {!collapsedSections.live && (
          <>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Execution action
            <select
              value={liveTrialActionId}
              onChange={onLiveTrialActionChange}
              className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
            >
              {liveTrialActions.length === 0 && <option value="">No execution actions</option>}
              {liveTrialActions.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Target agent
            <select
              value={liveTrialTargetAgent}
              onChange={onLiveTrialTargetAgentChange}
              className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
            >
              <option value="claude">claude</option>
              <option value="claude-code">claude-code</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Linked task ID (optional)
            <input
              value={liveTrialTaskId}
              onChange={onLiveTrialTaskIdChange}
              placeholder="task-123"
              className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Selected source entries (comma separated)
            <input
              value={liveTrialPinnedInput}
              onChange={onLiveTrialPinnedInputChange}
              placeholder="README.md, src"
              className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Excluded source entries (comma separated)
            <input
              value={liveTrialExcludedInput}
              onChange={onLiveTrialExcludedInputChange}
              placeholder="tmp, dist"
              className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Operator note
            <input
              value={liveTrialOperatorNote}
              onChange={onLiveTrialOperatorNoteChange}
              placeholder="Focus on core behavior"
              className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
            />
          </label>
        </div>
        <label className="mt-3 flex flex-col gap-1 text-xs text-slate-400">
          Run comment (optional)
          <input
            value={liveTrialApprovalComment}
            onChange={onLiveTrialApprovalCommentChange}
            placeholder="Optional context for this send"
            className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
          />
        </label>
        <label className="mt-3 inline-flex items-center gap-2 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={liveTrialApproved}
            onChange={onLiveTrialApprovedChange}
            className="h-3 w-3 rounded border border-slate-700 bg-slate-950/60"
          />
          Confirm direct send for this action
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onLiveTrialPreview}
            disabled={liveTrialLoading}
            className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-50"
          >
            Preview send
          </button>
          <button
            type="button"
            onClick={onLiveTrialExecute}
            disabled={liveTrialLoading}
            className="rounded-full border border-emerald-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-emerald-200 transition hover:bg-emerald-500/20 disabled:opacity-50"
          >
            Run send
          </button>
        </div>
        {liveTrialError && <p className="mt-2 text-[11px] text-rose-300">{liveTrialError}</p>}
        {selectedLiveTrialConfig && (
          <p className="mt-2 text-[11px] text-slate-500">
            Risk level: {selectedLiveTrialConfig.riskLevel} | Live enabled:{' '}
            {selectedLiveTrialConfig.liveEnabled ? 'yes' : 'no'}
          </p>
        )}
        {liveTrialPreview && (
          <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-[11px] text-slate-300">
            <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
              Send preview
            </p>
            <p className="mt-1">Action: {liveTrialPreview.actionLabel || liveTrialPreview.actionId}</p>
            <p className="mt-1">
              Target: {liveTrialPreview.targetAgent} / {liveTrialPreview.targetThread}
            </p>
            <p className="mt-1">
              Decision required: {liveTrialPreview.approvalState?.required ? 'yes' : 'no'}
            </p>
            <p className="mt-1">
              Selected files:{' '}
              {(liveTrialPreview.sendPackage?.selectedSourceFiles ?? []).join(', ') || 'none'}
            </p>
            <p className="mt-1 text-[10px] text-slate-500">
              Prompt summary: {liveTrialPreview.compactPromptSummary?.promptPreview || 'n/a'}
            </p>
          </div>
        )}
        {liveTrialResult && (
          <div className="mt-3 rounded-xl border border-emerald-900/70 bg-emerald-950/20 p-3 text-[11px] text-emerald-100">
            <p className="text-[10px] uppercase tracking-[0.3em] text-emerald-300">
              Execution result
            </p>
            <p className="mt-1">
              Status:{' '}
              {liveTrialResult.response?.status || liveTrialResult.providerResponse?.status || 'n/a'}
            </p>
            <p className="mt-1">Correlation: {liveTrialResult.correlationId || 'n/a'}</p>
            <p className="mt-1">
              Provider response ID:{' '}
              {liveTrialResult.providerResponse?.externalResponseId || 'n/a'}
            </p>
            <p className="mt-1 text-[10px] text-emerald-200/80">
              {liveTrialResult.response?.summary || 'No summary returned.'}
            </p>
          </div>
        )}
          </>
        )}
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">
          Orchestrator controls
        </h3>
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={() => toggleSection('controls')}
            aria-expanded={!collapsedSections.controls}
            className="rounded-full border border-slate-700 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-slate-200 transition hover:border-emerald-400/70 hover:text-emerald-200"
          >
            {collapsedSections.controls ? 'Expand' : 'Minimize'}
          </button>
        </div>
        {!collapsedSections.controls && (
          <>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <div className="space-y-2 text-xs text-slate-300">
            <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">Mode</p>
            <div className="flex flex-wrap gap-2">
              {['manual', 'auto', 'remote'].map((option) => (
                <button
                  key={option}
                  onClick={() => onModeToggle(option)}
                  disabled={modeUpdating}
                  className={`rounded-full border px-3 py-1 text-[11px] uppercase tracking-[0.3em] transition ${
                    mode === option
                      ? 'border-cyan-400 text-white'
                      : 'border-slate-700 text-slate-300 hover:border-cyan-400/60'
                  } disabled:opacity-50`}
                >
                  {option}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">Mode updates are project-global.</p>
          </div>
          <div className="space-y-2 text-xs text-slate-300">
            <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">
              Manual instructions
            </p>
            <textarea
              value={instructions}
              onChange={onInstructionsChange}
              rows={4}
              placeholder="Add operator notes for this project"
              className="w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
            />
          </div>
        </div>
          </>
        )}
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">
          Remote orchestration
        </h3>
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={() => toggleSection('remote')}
            aria-expanded={!collapsedSections.remote}
            className="rounded-full border border-slate-700 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-slate-200 transition hover:border-emerald-400/70 hover:text-emerald-200"
          >
            {collapsedSections.remote ? 'Expand' : 'Minimize'}
          </button>
        </div>
        <p className="text-xs text-slate-500">
          Token-protected endpoints for desktop and mobile control. Project selection now lives in
          the main shell.
        </p>
        {!collapsedSections.remote && (
          <>
        <div className="mt-4 space-y-3 text-sm">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-3 text-xs text-slate-300">
            <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">Active project</p>
            <p className="mt-2 text-slate-100">{activeProjectLabel || 'No project selected'}</p>
            <p className="mt-1 text-slate-500">Slug: {activeProjectSlug || 'unassigned'}</p>
          </div>
          <label className="flex flex-col gap-1 text-slate-400">
            Access token
            <input
              type="password"
              value={remoteToken}
              onChange={onRemoteTokenChange}
              className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
              placeholder="set ORCHESTRATOR_TOKEN in backend"
            />
          </label>
        </div>
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
          <p>{remoteStatus || 'Realtime queue status will appear here.'}</p>
          {remoteError && <p className="text-rose-300">Error: {remoteError}</p>}
        </div>
          </>
        )}
      </section>
    </>
  );
}

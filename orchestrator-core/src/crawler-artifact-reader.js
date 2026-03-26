'use strict';

/**
 * crawler-artifact-reader.js
 *
 * Reads the machine-readable output artifacts produced by the FreeCAD crawler
 * pipeline and returns structured summaries for orchestrator consumption.
 *
 * All reads are best-effort: missing or malformed files return null fields
 * rather than throwing, so callers can act on whatever is available.
 */

const fs = require('fs');
const path = require('path');

const CRAWLER_ROOT = 'E:\\Teach.Ai\\Tools\\Crawler';
const FREECAD_PROJECT_DIR = path.join(CRAWLER_ROOT, 'projects', 'freecad');

// Paths that are stable (single overwritten file per run)
const STABLE_PATHS = {
  runSummary: path.join(FREECAD_PROJECT_DIR, 'run-summary.json'),
  runSummaryHistory: path.join(FREECAD_PROJECT_DIR, 'run-summary-history.jsonl')
};

/**
 * Read and parse a JSON file. Returns null on any error.
 * @param {string} filePath
 * @returns {object|null}
 */
function readJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Read a file as text. Returns null on any error.
 * @param {string} filePath
 * @returns {string|null}
 */
function readText(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

/**
 * Read the latest run-summary.json.
 * @returns {{ found: boolean, data: object|null, path: string }}
 */
function readRunSummary() {
  const data = readJson(STABLE_PATHS.runSummary);
  return {
    found: data !== null,
    data,
    path: STABLE_PATHS.runSummary
  };
}

/**
 * Read the last N lines of run-summary-history.jsonl.
 * @param {number} [limit=10]
 * @returns {{ found: boolean, entries: object[], path: string }}
 */
function readRunSummaryHistory(limit = 10) {
  const text = readText(STABLE_PATHS.runSummaryHistory);
  if (text === null) {
    return { found: false, entries: [], path: STABLE_PATHS.runSummaryHistory };
  }
  const lines = text.split('\n').filter((l) => l.trim());
  const tail = lines.slice(-limit);
  const entries = tail.map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
  return { found: true, entries, path: STABLE_PATHS.runSummaryHistory };
}

/**
 * Given a run-summary artifact_paths map, resolve and read the artifact at
 * the given key. Returns { found, data, path }.
 * @param {object} artifactPaths  map from run-summary.artifact_paths
 * @param {string} key
 * @returns {{ found: boolean, data: object|null, path: string|null }}
 */
function readArtifact(artifactPaths, key) {
  const filePath = artifactPaths?.[key];
  if (!filePath) {
    return { found: false, data: null, path: null };
  }
  const data = readJson(filePath);
  return { found: data !== null, data, path: filePath };
}

/**
 * Read the latest transition manifest from the artifact paths recorded in
 * run-summary. Includes transition status, fresh-document state, disposition,
 * and session harness diagnostic if present.
 * @param {object} artifactPaths  map from run-summary.artifact_paths
 * @returns {{ found: boolean, data: object|null, path: string|null }}
 */
function readTransitionManifest(artifactPaths) {
  return readArtifact(artifactPaths, 'transition_manifest');
}

/**
 * Read the latest coaching-state manifest from artifact paths.
 * @param {object} artifactPaths
 * @returns {{ found: boolean, data: object|null, path: string|null }}
 */
function readCoachingStateManifest(artifactPaths) {
  return readArtifact(artifactPaths, 'coaching_state_manifest');
}

/**
 * Read the latest UI snapshot from artifact paths.
 * @param {object} artifactPaths
 * @returns {{ found: boolean, data: object|null, path: string|null }}
 */
function readUiSnapshot(artifactPaths) {
  return readArtifact(artifactPaths, 'ui_snapshot');
}

/**
 * Read the repeatability summary from artifact paths.
 * @param {object} artifactPaths
 * @returns {{ found: boolean, data: object|null, path: string|null }}
 */
function readRepeatabilityRecord(artifactPaths) {
  return readArtifact(artifactPaths, 'repeatability_summary');
}

/**
 * Build a compact diagnostic snapshot from the latest run artifacts.
 * Returns everything the orchestrator needs to assess run health and decide
 * next actions, without exposing raw artifact bytes.
 *
 * @param {{ artifactPaths?: object }} [options]
 * @returns {object}
 */
function buildRunDiagnostic(options = {}) {
  const summaryResult = readRunSummary();
  const summary = summaryResult.data;
  const artifactPaths = options.artifactPaths ?? summary?.artifact_paths ?? {};

  const transition = readTransitionManifest(artifactPaths);
  const coachingState = readCoachingStateManifest(artifactPaths);
  const uiSnapshot = readUiSnapshot(artifactPaths);
  const repeatability = readRepeatabilityRecord(artifactPaths);

  // Extract key signals from transition manifest
  const transitionData = transition.data ?? {};
  const freshDocPolicy = transitionData.fresh_document_policy ?? {};
  const freshDocSetup = transitionData.fresh_document_setup ?? {};
  const docDisposition = transitionData.document_disposition ?? {};
  const sessionHarnessDiag = transitionData.session_harness_diagnostic ?? null;

  // Extract key signals from UI snapshot
  const uiData = uiSnapshot.data ?? {};
  const captureStatus = uiData.capture_status ?? null;
  const captureState = uiData.capture_state ?? null;
  const coachingUsefulness = uiData.coaching_usefulness?.category ?? null;

  // Extract key signals from coaching-state manifest
  const csData = coachingState.data ?? {};
  const lessonEvaluationCount = Array.isArray(csData.lesson_evaluations)
    ? csData.lesson_evaluations.length
    : null;

  // Extract repeatability signals
  const repData = repeatability.data ?? {};
  const fullTwoStepCompletions = repData.full_two_step_completion_count ?? null;
  const attemptsCompleted = repData.attempts_completed ?? null;

  return {
    runId: summary?.run_id ?? null,
    timestamp: summary?.timestamp ?? null,
    status: summary?.status ?? null,
    pipeline: summary?.pipeline ?? null,
    target: summary?.target ?? null,
    laneOutcomes: summary?.lane_outcomes ?? {},
    transitionStatus: summary?.transition_status ?? null,
    freshDocumentEstablished: summary?.fresh_document_established ?? null,
    disposition: summary?.disposition ?? null,
    artifactPaths,
    // Expanded signals from child artifacts
    ui: {
      captureStatus,
      captureState,
      coachingUsefulness
    },
    transition: {
      documentState: freshDocPolicy.document_state ?? null,
      freshDocumentEstablished: freshDocSetup.fresh_document_established ?? null,
      dispositionDecision: docDisposition.disposition_decision ?? null,
      finalSessionCleanliness: docDisposition.final_session_cleanliness ?? null,
      sessionHarnessStatus: sessionHarnessDiag?.final_status ?? null
    },
    coaching: {
      lessonEvaluationCount
    },
    repeatability: {
      fullTwoStepCompletions,
      attemptsCompleted,
      rate:
        attemptsCompleted && fullTwoStepCompletions !== null
          ? `${fullTwoStepCompletions}/${attemptsCompleted}`
          : null
    },
    availability: {
      runSummary: summaryResult.found,
      transitionManifest: transition.found,
      coachingStateManifest: coachingState.found,
      uiSnapshot: uiSnapshot.found,
      repeatabilitySummary: repeatability.found
    }
  };
}

module.exports = {
  readRunSummary,
  readRunSummaryHistory,
  readTransitionManifest,
  readCoachingStateManifest,
  readUiSnapshot,
  readRepeatabilityRecord,
  readArtifact,
  buildRunDiagnostic,
  // Expose paths for tests / tooling
  STABLE_PATHS,
  FREECAD_PROJECT_DIR,
  CRAWLER_ROOT
};

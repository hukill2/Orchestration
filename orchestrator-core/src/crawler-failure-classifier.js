'use strict';

/**
 * crawler-failure-classifier.js
 *
 * Maps crawler run-summary outcomes and artifact signals to one of the six
 * orchestrator-facing failure classes agreed in AMB-006:
 *
 *   autonomous_retry      — transient failure; retry without human involvement
 *   human_proof_required  — seam cannot distinguish states automatically; human must act
 *   environment_blocked   — FreeCAD not installed / not launchable on this machine
 *   session_blocked       — session harness or window-manager issue; may need restart
 *   architecture_blocked  — policy/refusal-first gate; escalate to architect
 *   partial_success       — some lanes ok, some partial; no intervention needed
 *
 * Inputs: the compact diagnostic object from crawler-artifact-reader.buildRunDiagnostic().
 * Output: { classification, confidence, reason, retryRecommended, escalate }
 */

const CLASSIFICATIONS = {
  AUTONOMOUS_RETRY: 'autonomous_retry',
  HUMAN_PROOF_REQUIRED: 'human_proof_required',
  ENVIRONMENT_BLOCKED: 'environment_blocked',
  SESSION_BLOCKED: 'session_blocked',
  ARCHITECTURE_BLOCKED: 'architecture_blocked',
  PARTIAL_SUCCESS: 'partial_success'
};

/**
 * @typedef {Object} ClassifierResult
 * @property {string} classification  one of the six named classes
 * @property {string} confidence      'high' | 'medium' | 'low'
 * @property {string} reason          human-readable explanation
 * @property {boolean} retryRecommended
 * @property {boolean} escalate       true if human or architect attention is needed
 */

/**
 * Classify a crawler run diagnostic.
 *
 * @param {object} diagnostic  output of buildRunDiagnostic()
 * @returns {ClassifierResult}
 */
function classifyRunDiagnostic(diagnostic) {
  const {
    status,
    laneOutcomes = {},
    transitionStatus,
    disposition,
    ui = {},
    transition = {},
    repeatability = {}
  } = diagnostic ?? {};

  // ── 1. Environment blocked ────────────────────────────────────────────────
  // FreeCAD binary not found or UI capture explicitly refused because
  // no FreeCAD process was detectable.
  if (ui.captureStatus === 'no_freecad') {
    return result(
      CLASSIFICATIONS.ENVIRONMENT_BLOCKED,
      'high',
      'UI capture refused: no FreeCAD process detected. FreeCAD may not be installed or the executable path is wrong.',
      false,
      true
    );
  }

  // ── 2. Architecture blocked ───────────────────────────────────────────────
  // Refusal-first gate fired: pipeline deliberately declined to proceed
  // because the seam cannot distinguish structural states safely.
  if (ui.captureStatus === 'refused' || disposition === 'refused' || transitionStatus === 'refused') {
    return result(
      CLASSIFICATIONS.ARCHITECTURE_BLOCKED,
      'high',
      'Pipeline refused to proceed at a refusal-first seam. Escalate to architect to clear the gate or advance the seam model.',
      false,
      true
    );
  }

  // ── 3. Human proof required ───────────────────────────────────────────────
  // A seam was reached that requires a human demonstration to clear.
  // Signalled by transition disposition or explicit harness status.
  const harnessStatus = transition.sessionHarnessStatus ?? '';
  if (
    harnessStatus === 'needs_human_proof' ||
    transition.dispositionDecision === 'needs_human_proof' ||
    disposition === 'needs_human_proof'
  ) {
    return result(
      CLASSIFICATIONS.HUMAN_PROOF_REQUIRED,
      'high',
      'A seam requires human-proof input to advance. A human must perform the action once so the harness can record it.',
      false,
      true
    );
  }

  // ── 4. Session blocked ────────────────────────────────────────────────────
  // Window-manager or session harness issue: FreeCAD may be running but
  // the session is in a bad state.
  if (
    transitionStatus === 'blocked' ||
    disposition === 'blocked' ||
    harnessStatus === 'blocked' ||
    ui.captureStatus === 'session_blocked'
  ) {
    return result(
      CLASSIFICATIONS.SESSION_BLOCKED,
      'medium',
      'Session or window-manager is blocked. A FreeCAD restart or session reset may unblock.',
      true,
      false
    );
  }

  // ── 5. Autonomous retry ───────────────────────────────────────────────────
  // UI captured but session not clean; or a partial run that looks transient.
  // Repeatability < 100 % but > 0 % suggests the step occasionally works.
  const { fullTwoStepCompletions, attemptsCompleted } = repeatability;
  const hasRepeatabilityData =
    typeof fullTwoStepCompletions === 'number' && typeof attemptsCompleted === 'number';
  const partialRepeatability =
    hasRepeatabilityData && attemptsCompleted > 0 && fullTwoStepCompletions < attemptsCompleted;

  if (status === 'partial' && !_anyLaneRefused(laneOutcomes) && partialRepeatability) {
    return result(
      CLASSIFICATIONS.AUTONOMOUS_RETRY,
      'medium',
      `Partial run with flaky repeatability (${fullTwoStepCompletions}/${attemptsCompleted}). Autonomous retry is appropriate.`,
      true,
      false
    );
  }

  // Docs-only partial (UI refused but docs lane ok) is also retry-eligible
  // if the FreeCAD binary is presumably present (no explicit no_freecad signal).
  if (status === 'partial' && laneOutcomes.docs === 'ok' && laneOutcomes.ui !== 'ok') {
    return result(
      CLASSIFICATIONS.AUTONOMOUS_RETRY,
      'low',
      'Docs lane succeeded but UI lane was partial. Retry may improve UI capture on next run.',
      true,
      false
    );
  }

  // ── 6. Partial success ────────────────────────────────────────────────────
  // Some lanes degraded but no clear error signal — record and continue.
  if (status === 'partial') {
    return result(
      CLASSIFICATIONS.PARTIAL_SUCCESS,
      'medium',
      `Run completed with partial status. Lane outcomes: docs=${laneOutcomes.docs ?? '?'}, ui=${laneOutcomes.ui ?? '?'}, fusion=${laneOutcomes.fusion ?? '?'}.`,
      false,
      false
    );
  }

  // ── 7. Full success ───────────────────────────────────────────────────────
  // All lanes ok. Still emit partial_success classification so the caller
  // has a uniform result shape; retryRecommended=false, escalate=false.
  return result(
    CLASSIFICATIONS.PARTIAL_SUCCESS,
    'high',
    'All lanes completed successfully.',
    false,
    false
  );
}

/**
 * Classify directly from a raw run-summary object (convenience wrapper).
 * @param {object} runSummary  parsed run-summary.json content
 * @returns {ClassifierResult}
 */
function classifyRunSummary(runSummary) {
  if (!runSummary) {
    return result(
      CLASSIFICATIONS.AUTONOMOUS_RETRY,
      'low',
      'No run-summary.json found. The run may not have completed.',
      true,
      false
    );
  }

  // Build a minimal diagnostic from the flat run-summary fields.
  const diagnostic = {
    status: runSummary.status ?? null,
    laneOutcomes: runSummary.lane_outcomes ?? {},
    transitionStatus: runSummary.transition_status ?? null,
    disposition: runSummary.disposition ?? null,
    freshDocumentEstablished: runSummary.fresh_document_established ?? null,
    artifactPaths: runSummary.artifact_paths ?? {},
    ui: {
      captureStatus: null,
      captureState: null,
      coachingUsefulness: null
    },
    transition: {
      documentState: null,
      freshDocumentEstablished: runSummary.fresh_document_established ?? null,
      dispositionDecision: null,
      finalSessionCleanliness: null,
      sessionHarnessStatus: null
    },
    coaching: { lessonEvaluationCount: null },
    repeatability: { fullTwoStepCompletions: null, attemptsCompleted: null, rate: null }
  };

  return classifyRunDiagnostic(diagnostic);
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function result(classification, confidence, reason, retryRecommended, escalate) {
  return { classification, confidence, reason, retryRecommended, escalate };
}

function _anyLaneRefused(laneOutcomes) {
  return Object.values(laneOutcomes).some((v) => v === 'refused');
}

module.exports = {
  classifyRunDiagnostic,
  classifyRunSummary,
  CLASSIFICATIONS
};

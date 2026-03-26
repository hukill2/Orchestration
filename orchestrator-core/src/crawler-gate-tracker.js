'use strict';

/**
 * crawler-gate-tracker.js
 *
 * Manages the gate-state.json registry for human-proof seams in the FreeCAD
 * crawler project.
 *
 * A "gate" represents a seam that the automated pipeline cannot traverse
 * autonomously. A human must perform the action once; that demonstration is
 * recorded here. Gates are valid indefinitely until explicitly invalidated.
 *
 * Gate state file: E:\Orchestrator\projects\crawler\gate-state.json
 *
 * Known seam that currently requires a gate:
 *   - part_design_workbench_selector: automated click produces no observable
 *     state change; human click succeeds.
 */

const fs = require('fs');
const path = require('path');

const GATE_STATE_PATH = path.join(
  __dirname,
  '..',
  '..',
  'projects',
  'crawler',
  'gate-state.json'
);

const KNOWN_GATES = {
  PART_DESIGN_WORKBENCH_SELECTOR: 'part_design_workbench_selector'
};

// ── I/O helpers ───────────────────────────────────────────────────────────────

function readState() {
  try {
    const raw = fs.readFileSync(GATE_STATE_PATH, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return { version: 1, gates: [], updatedAt: new Date().toISOString() };
  }
}

function writeState(state) {
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(GATE_STATE_PATH, JSON.stringify(state, null, 2) + '\n', 'utf-8');
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * List all gates (both valid and invalidated).
 * @returns {object[]}
 */
function listGates() {
  return readState().gates ?? [];
}

/**
 * List only gates that are currently valid (not invalidated).
 * @returns {object[]}
 */
function listValidGates() {
  return listGates().filter((g) => g.valid !== false);
}

/**
 * Check whether a named gate has been cleared and is still valid.
 * @param {string} gateId
 * @returns {boolean}
 */
function isGateCleared(gateId) {
  return listValidGates().some((g) => g.gateId === gateId);
}

/**
 * Get a specific gate entry by id.
 * @param {string} gateId
 * @returns {object|null}
 */
function getGate(gateId) {
  return listGates().find((g) => g.gateId === gateId) ?? null;
}

/**
 * Record that a human has cleared a gate.
 *
 * @param {string} gateId       identifier for the seam gate
 * @param {object} [options]
 * @param {string} [options.clearedBy]   who performed the action (default: 'human')
 * @param {string} [options.evidence]    description of what was observed
 * @param {string} [options.notes]       free-text notes
 * @returns {object}  the new gate entry
 */
function clearGate(gateId, options = {}) {
  if (!gateId || typeof gateId !== 'string') {
    throw new Error('clearGate: gateId must be a non-empty string');
  }
  const state = readState();
  state.gates = state.gates ?? [];

  // Remove any existing entry for this gate before re-recording
  state.gates = state.gates.filter((g) => g.gateId !== gateId);

  const entry = {
    gateId,
    valid: true,
    clearedAt: new Date().toISOString(),
    clearedBy: options.clearedBy ?? 'human',
    evidence: options.evidence ?? '',
    notes: options.notes ?? '',
    invalidatedAt: null,
    invalidatedReason: null
  };

  state.gates.push(entry);
  writeState(state);
  return entry;
}

/**
 * Invalidate a gate so the seam is treated as uncleared again.
 *
 * @param {string} gateId
 * @param {string} [reason]  why the gate was invalidated
 * @returns {object|null}  the updated gate entry, or null if not found
 */
function invalidateGate(gateId, reason = '') {
  const state = readState();
  const entry = (state.gates ?? []).find((g) => g.gateId === gateId);
  if (!entry) return null;
  entry.valid = false;
  entry.invalidatedAt = new Date().toISOString();
  entry.invalidatedReason = reason;
  writeState(state);
  return entry;
}

/**
 * Build a summary object describing which known gates are cleared/blocked.
 * Useful for including in orchestrator run context.
 * @returns {object}
 */
function buildGateSummary() {
  const valid = listValidGates();
  const clearedIds = new Set(valid.map((g) => g.gateId));

  const summary = {};
  for (const [name, id] of Object.entries(KNOWN_GATES)) {
    summary[id] = {
      name,
      cleared: clearedIds.has(id),
      entry: valid.find((g) => g.gateId === id) ?? null
    };
  }
  return {
    gates: summary,
    clearedCount: valid.length,
    knownGateCount: Object.keys(KNOWN_GATES).length,
    allKnownGatesCleared: Object.values(KNOWN_GATES).every((id) => clearedIds.has(id))
  };
}

/**
 * Check if the FreeCAD executable exists at the configured path.
 * Returns a warning string if it cannot be found, or null if it looks ok.
 *
 * @param {string} [executablePath]  defaults to the standard install path
 * @returns {string|null}
 */
function checkFreecadExecutable(executablePath) {
  const target =
    executablePath ??
    process.env.FREECAD_SESSION_EXECUTABLE ??
    'C:\\Program Files\\FreeCAD 1.0\\bin\\freecad.exe';
  try {
    fs.accessSync(target, fs.constants.F_OK);
    return null; // found
  } catch {
    return (
      `FreeCAD executable not found at: ${target}. ` +
      'Set FREECAD_SESSION_EXECUTABLE to the correct path or install FreeCAD 1.0.'
    );
  }
}

module.exports = {
  listGates,
  listValidGates,
  isGateCleared,
  getGate,
  clearGate,
  invalidateGate,
  buildGateSummary,
  checkFreecadExecutable,
  KNOWN_GATES,
  GATE_STATE_PATH
};

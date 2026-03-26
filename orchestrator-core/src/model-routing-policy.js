const DEFAULT_POLICY = Object.freeze({
  cheapModel: process.env.ANTHROPIC_PLANNER_MODEL || 'claude-sonnet-4-6',
  escalationModel: process.env.ANTHROPIC_ESCALATION_MODEL || 'claude-opus-4-6',
  plannerDefaultModel: process.env.ANTHROPIC_PLANNER_MODEL || 'claude-sonnet-4-6',
  codexDefaultModel: process.env.ANTHROPIC_EXECUTOR_MODEL || 'claude-sonnet-4-5-20250929',
  escalationCap: 1,
  operatorOverrideModel: '',
  operatorOverrideReason: ''
});

const ESCALATION_REASON_ORDER = [
  'architectural_breadth',
  'high_risk',
  'ambiguity',
  'long_horizon',
  'mini_failed_capability_limit'
];

function normalizePolicy(input = {}) {
  return {
    cheapModel: String(input.cheapModel ?? DEFAULT_POLICY.cheapModel).trim() || DEFAULT_POLICY.cheapModel,
    escalationModel:
      String(input.escalationModel ?? DEFAULT_POLICY.escalationModel).trim() || DEFAULT_POLICY.escalationModel,
    plannerDefaultModel:
      String(input.plannerDefaultModel ?? input.cheapModel ?? DEFAULT_POLICY.plannerDefaultModel).trim() ||
      DEFAULT_POLICY.plannerDefaultModel,
    codexDefaultModel:
      String(input.codexDefaultModel ?? input.cheapModel ?? DEFAULT_POLICY.codexDefaultModel).trim() ||
      DEFAULT_POLICY.codexDefaultModel,
    escalationCap: Number.isFinite(Number(input.escalationCap))
      ? Math.max(0, Number(input.escalationCap))
      : DEFAULT_POLICY.escalationCap,
    operatorOverrideModel: String(input.operatorOverrideModel ?? '').trim(),
    operatorOverrideReason: String(input.operatorOverrideReason ?? '').trim()
  };
}

function countCapabilityFailures(task = {}) {
  const history = Array.isArray(task.history) ? task.history : [];
  return history.filter((entry) => {
    const metadata = entry?.metadata ?? {};
    const classification = String(
      metadata.executionClassification ?? metadata.classification ?? metadata.failureCategory ?? ''
    )
      .trim()
      .toLowerCase();
    return classification === 'capability_related' || classification === 'mini_failed_capability_limit';
  }).length;
}

function collectEscalationEvidence(task = {}) {
  const text = [
    task.title ?? '',
    task.description ?? '',
    task.objective ?? '',
    task.metadata?.description ?? '',
    task.metadata?.objective ?? ''
  ]
    .join(' ')
    .toLowerCase();

  const evidence = [];
  if (
    ['architecture', 'repo-wide', 'cross-cutting', 'shared interface', 'contract', 'multi-file', 'refactor'].some(
      (term) => text.includes(term)
    )
  ) {
    evidence.push({
      category: 'architectural_breadth',
      evidence: 'Task text indicates repo-wide or shared-interface changes.'
    });
  }
  if (
    (task.metadata?.riskLevel ?? task.riskLevel ?? '').toLowerCase() === 'high' ||
    ['security', 'auth', 'permission', 'secret', 'billing', 'approval', 'delete', 'destroy'].some((term) =>
      text.includes(term)
    )
  ) {
    evidence.push({
      category: 'high_risk',
      evidence: 'Task is high-risk or touches security, approvals, destructive operations, or billing.'
    });
  }
  if (['ambiguous', 'unclear', 'conflicting', 'tradeoff', 'interpretation'].some((term) => text.includes(term))) {
    evidence.push({
      category: 'ambiguity',
      evidence: 'Task wording indicates ambiguity or competing interpretations.'
    });
  }
  if (['migration', 'multi-step', 'consistency', 'long horizon', 'large refactor'].some((term) => text.includes(term))) {
    evidence.push({
      category: 'long_horizon',
      evidence: 'Task wording indicates extended planning or consistency across many edits.'
    });
  }
  const capabilityFailures = countCapabilityFailures(task);
  if (capabilityFailures >= 2) {
    evidence.push({
      category: 'mini_failed_capability_limit',
      evidence: `Task history shows ${capabilityFailures} capability-related mini failures.`
    });
  }
  return evidence;
}

function classifyTask(task = {}) {
  const risk = String(task.metadata?.riskLevel ?? task.riskLevel ?? 'low').trim().toLowerCase();
  if (risk === 'high') {
    return 'high';
  }
  const evidence = collectEscalationEvidence(task);
  if (evidence.some((entry) => ['architectural_breadth', 'ambiguity', 'long_horizon'].includes(entry.category))) {
    return 'high';
  }
  if (risk === 'medium' || evidence.length > 0) {
    return 'medium';
  }
  return 'low';
}

function resolveModelRoute({ agentId, task = null, policy = {}, operatorOverride = null }) {
  const normalized = normalizePolicy(policy);
  const classification = classifyTask(task ?? {});
  const evidence = collectEscalationEvidence(task ?? {});
  const priorAttempts = countCapabilityFailures(task ?? {});
  const defaultModel = agentId === 'claude-code' ? normalized.codexDefaultModel : normalized.plannerDefaultModel;
  let selectedModel = defaultModel;
  let escalated = false;
  let reasonCategory = '';
  let reasonEvidence = [];

  if (operatorOverride?.model) {
    selectedModel = String(operatorOverride.model).trim();
    reasonCategory = 'operator_override';
    reasonEvidence = [String(operatorOverride.reason ?? 'Operator selected an explicit model.').trim()];
    return {
      classification,
      model: selectedModel,
      defaultModel,
      escalated: selectedModel !== defaultModel,
      reasonCategory,
      evidence: reasonEvidence,
      priorAttempts,
      policy: normalized
    };
  }

  if (normalized.operatorOverrideModel) {
    selectedModel = normalized.operatorOverrideModel;
    reasonCategory = 'operator_override';
    reasonEvidence = [normalized.operatorOverrideReason || 'Operator selected an explicit default route.'];
    return {
      classification,
      model: selectedModel,
      defaultModel,
      escalated: selectedModel !== defaultModel,
      reasonCategory,
      evidence: reasonEvidence,
      priorAttempts,
      policy: normalized
    };
  }

  const escalationSignal = evidence.find((entry) => ESCALATION_REASON_ORDER.includes(entry.category));
  if (escalationSignal && normalized.escalationCap > 0) {
    selectedModel = normalized.escalationModel;
    escalated = selectedModel !== defaultModel;
    reasonCategory = escalationSignal.category;
    reasonEvidence = [escalationSignal.evidence];
  }

  return {
    classification,
    model: selectedModel,
    defaultModel,
    escalated,
    reasonCategory,
    evidence: reasonEvidence,
    priorAttempts,
    policy: normalized
  };
}

module.exports = {
  DEFAULT_POLICY,
  normalizePolicy,
  classifyTask,
  resolveModelRoute
};

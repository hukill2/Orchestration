from pathlib import Path
import re

path = Path("ui/src/App.jsx")
text = path.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n")

active_tasks_pattern = re.compile(r"const activeTasks = useMemo\(\(\) => initialTasks, \[\]\);")
text, count = active_tasks_pattern.subn(
    "const activeTasks = useMemo(() => (remoteTasks.length > 0 ? remoteTasks : initialTasks), [remoteTasks]);",
    text,
    count=1,
)
if count != 1:
    raise SystemExit("activeTasks declaration not found")

submit_update_pattern = re.compile(
    r"setRemoteStatus\('Remote operation succeeded'\);\s+await fetchRemoteTasks\(\);",
    re.S,
)
text, count = submit_update_pattern.subn(
    "setRemoteStatus('Remote operation succeeded');\n      await fetchRemoteTasks();\n      await fetchStatus();\n      await fetchTimeline();",
    text,
    count=1,
)
if count != 1:
    raise SystemExit("submitRemoteAction success block not found")

insert_after = """  const submitRemoteAction = async (path, options = {}) => {
    setRemoteStatus(`Sending request to ${path}`);
    try {
      const response = await fetch(path, options);
      if (!response.ok) {
        throw new Error(await response.text());
      }
      setRemoteStatus('Remote operation succeeded');
      await fetchRemoteTasks();
      await fetchStatus();
      await fetchTimeline();
    } catch (error) {
      setRemoteError(error.message);
    }
  };
"""

insert_block = """

  const fetchTaskDetails = async (taskId) => {
    if (!taskId) {
      return null;
    }
    const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${taskId}`, {
      headers: authHeaders()
    });
    if (!response.ok) {
      throw new Error(await response.text());
    }
    const payload = await response.json();
    setSelectedTask(payload);
    return payload;
  };

  const handleAlertAction = async (alert, action) => {
    if (!alert) {
      return;
    }
    if (action === 'open_task') {
      if (alert.taskId) {
        await fetchTaskDetails(alert.taskId);
      }
      return;
    }
    if (action === 'open_timeline') {
      setTimelineFilters((prev) => ({
        ...prev,
        taskId: alert.taskId ?? '',
        correlationId: alert.correlationId ?? ''
      }));
      if (alert.taskId) {
        await fetchTaskDetails(alert.taskId).catch(() => null);
      }
      return;
    }
    const body =
      action === 'reject'
        ? { reason: 'Rejected from operator panel' }
        : action === 'retry'
        ? { reason: 'Retry requested from operator panel' }
        : {};
    await submitRemoteAction(`${apiBaseUrl}/projects/${remoteProject}/alerts/${encodeURIComponent(alert.id)}/${action}`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body)
    });
    if (alert.taskId) {
      await fetchTaskDetails(alert.taskId).catch(() => null);
    }
  };
"""

submit_block_pattern = re.compile(
    r"(const submitRemoteAction = async \(path, options = \{\}\) => \{.*?\n  \};)",
    re.S,
)
text, count = submit_block_pattern.subn(lambda match: match.group(1) + insert_block, text, count=1)
if count != 1:
    raise SystemExit("submitRemoteAction block not found")

status_pattern = re.compile(
    r"""<div className="mt-3 space-y-2">\s*<p className="text-\[10px\] uppercase tracking-\[0\.3em\] text-slate-500">Operator alerts</p>.*?</div>\s*</>""",
    re.S,
)

status_replacement = """                <div className="mt-3 space-y-2">
                  <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Operator alerts</p>
                  {statusInfo.alerts?.items?.length ? (
                    <div className="space-y-2">
                      {statusInfo.alerts.items.map((alert) => (
                        <div
                          key={alert.id}
                          className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-[11px] text-slate-200"
                        >
                          <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
                            <div>
                              <p className="text-[10px] uppercase tracking-[0.28em] text-slate-500">{alert.type}</p>
                              <p className="mt-1 font-semibold text-white">{alert.message}</p>
                              <p className="mt-1 text-slate-400">{alert.detail || 'No additional detail'}</p>
                              <div className="mt-2 flex flex-wrap gap-2 text-[10px] text-slate-500">
                                <span>severity {alert.severity}</span>
                                <span>task {alert.taskId || 'n/a'}</span>
                                <span>corr {alert.correlationId || 'n/a'}</span>
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {(alert.actions ?? []).map((action) => (
                                <button
                                  key={action}
                                  onClick={() => handleAlertAction(alert, action)}
                                  className="rounded-full border border-slate-700 px-3 py-1 text-[10px] uppercase tracking-[0.28em] text-slate-300 transition hover:border-cyan-400 hover:text-white"
                                >
                                  {action.replace('_', ' ')}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500">No active alerts.</p>
                  )}
                  <p className="text-[11px] text-slate-400">
                    Pending approvals: {statusInfo.alerts?.pendingApprovals?.length ?? 0}
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Schema violations: {statusInfo.alerts?.schemaViolations?.count ?? 0}
                    {statusInfo.alerts?.schemaViolations?.last?.message ? ` - last: ${statusInfo.alerts.schemaViolations.last.message}` : ''}
                  </p>
                </div>"""

text, count = status_pattern.subn(status_replacement + "\n              </>", text, count=1)
if count != 1:
    raise SystemExit("Status alert section not replaced")

remote_task_pattern = re.compile(
    r"""\{remoteTasks\.map\(\(task\) => \(\s*<div key=\{task\.id\} className="rounded-xl border border-slate-800 bg-slate-900/60 p-2">\s*<p className="font-semibold text-white">\{task\.title\}</p>\s*<p className="text-\[11px\] text-slate-500">\s*\{task\.status\} .*?</p>\s*</div>\s*\)\)\}""",
    re.S,
)

remote_task_replacement = """              {remoteTasks.map((task) => (
                <button
                  key={task.id}
                  onClick={() => setSelectedTask(task)}
                  className="w-full rounded-xl border border-slate-800 bg-slate-900/60 p-2 text-left transition hover:border-cyan-400/60"
                >
                  <p className="font-semibold text-white">{task.title}</p>
                  <p className="text-[11px] text-slate-500">
                    {task.status} - priority {task.priority ?? 0}
                  </p>
                </button>
              ))}"""

text, count = remote_task_pattern.subn(remote_task_replacement, text, count=1)
if count != 1:
    raise SystemExit("Remote task list not replaced")

path.write_text(text.replace("\n", "\r\n"), encoding="utf-8")

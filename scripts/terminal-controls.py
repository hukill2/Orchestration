from pathlib import Path
path = Path('../ui/src/App.jsx')
text = path.read_text()
marker = "  const [stream, setStream] = useState([]);\n"
if marker not in text:
    raise SystemExit('marker missing')
insert = "  const [stream, setStream] = useState([]);\n  const [chatInput, setChatInput] = useState('');\n  const [codexInput, setCodexInput] = useState('');\n"
text = text.replace(marker, insert, 1)
handler_block = "  const handleChatTerminalAction = (action) => {\n    setRemoteStatus('ChatGPT terminal ' + action + (chatInput ? ': ' + chatInput : ''));\n    setChatInput('');\n  };\n  const handleCodexTerminalAction = (action) => {\n    setRemoteStatus('Codex terminal ' + action + (codexInput ? ': ' + codexInput : ''));\n    setCodexInput('');\n  };\n\n  return ("
if '  return (' not in text:
    raise SystemExit('return marker missing')
text = text.replace('  return (', handler_block, 1)
chat_controls = ("              <div class=\"mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-400\">\r\n"
                "                <input\r\n"
                "                  type=\"text\"\r\n"
                "                  value={chatInput}\r\n"
                "                  onChange={(event) => setChatInput(event.target.value)}\r\n"
                "                  placeholder=\"ChatGPT prompt...\"\r\n"
                "                  className=\"flex-1 min-w-[140px] rounded-full border border-slate-700 bg-slate-950/80 px-3 py-1 text-xs text-slate-200 placeholder:text-slate-500\"\r\n"
                "                />\r\n"
                "                <button\r\n"
                "                  onClick={() => handleChatTerminalAction('approve')}\r\n"
                "                  className=\"rounded-full border border-emerald-500 px-3 py-1 uppercase tracking-[0.3em] text-emerald-200\"\r\n"
                "                >\r\n"
                "                  Approve\r\n"
                "                </button>\r\n"
                "                <button\r\n"
                "                  onClick={() => handleChatTerminalAction('deny')}\r\n"
                "                  className=\"rounded-full border border-rose-500 px-3 py-1 uppercase tracking-[0.3em] text-rose-200\"\r\n"
                "                >\r\n"
                "                  Deny\r\n"
                "                </button>\r\n"
                "                <button\r\n"
                "                  onClick={() => handleChatTerminalAction('send')}\r\n"
                "                  className=\"rounded-full border border-cyan-500 px-3 py-1 uppercase tracking-[0.3em] text-cyan-200\"\r\n"
                "                >\r\n"
                "                  Send\r\n"
                "                </button>\r\n"
                "              </div>\r\n")
codex_controls = ("              <div class=\"mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-400\">\r\n"
                "                <input\r\n"
                "                  type=\"text\"\r\n"
                "                  value={codexInput}\r\n"
                "                  onChange={(event) => setCodexInput(event.target.value)}\r\n"
                "                  placeholder=\"Codex command...\"\r\n"
                "                  className=\"flex-1 min-w-[140px] rounded-full border border-slate-700 bg-slate-950/80 px-3 py-1 text-xs text-slate-200 placeholder:text-slate-500\"\r\n"
                "                />\r\n"
                "                <button\r\n"
                "                  onClick={() => handleCodexTerminalAction('approve')}\r\n"
                "                  className=\"rounded-full border border-emerald-400 px-3 py-1 uppercase tracking-[0.3em] text-emerald-200\"\r\n"
                "                >\r\n"
                "                  Approve\r\n"
                "                </button>\r\n"
                "                <button\r\n"
                "                  onClick={() => handleCodexTerminalAction('deny')}\r\n"
                "                  className=\"rounded-full border border-rose-400 px-3 py-1 uppercase tracking-[0.3em] text-rose-200\"\r\n"
                "                >\r\n"
                "                  Deny\r\n"
                "                </button>\r\n"
                "                <button\r\n"
                "                  onClick={() => handleCodexTerminalAction('send')}\r\n"
                "                  className=\"rounded-full border border-cyan-400 px-3 py-1 uppercase tracking-[0.3em] text-cyan-200\"\r\n"
                "                >\r\n"
                "                  Send\r\n"
                "                </button>\r\n"
                "              </div>\r\n")
pattern = '              ))}\r\n            </div>'
first = text.find(pattern)
if first == -1:
    raise SystemExit('chat pattern missing')
text = text[:first] + '              ))}\r\n' + chat_controls + '            </div>' + text[first+len(pattern):]
second = text.find(pattern, first + len(chat_controls))
if second == -1:
    raise SystemExit('codex pattern missing')
text = text[:second] + '              ))}\r\n' + codex_controls + '            </div>' + text[second+len(pattern):]
path.write_text(text)

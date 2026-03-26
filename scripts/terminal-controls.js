const fs = require('fs');
const path = require('path');
const filePath = path.resolve(__dirname, '../ui/src/App.jsx');
let content = fs.readFileSync(filePath, 'utf8');
const streamMarker = '  const [stream, setStream] = useState([]);\n';
const streamInsert =   const [stream, setStream] = useState([]);\n  const [chatInput, setChatInput] = useState('');\n  const [codexInput, setCodexInput] = useState('');\n;;
if (!content.includes(streamMarker)) throw new Error('stream marker missing');
content = content.replace(streamMarker, streamInsert);
const returnMarker = '  return (';
const handlerBlock = `  const handleChatTerminalAction = (action) => {
    setRemoteStatus(`ChatGPT terminal ${action}${chatInput ? `: ${chatInput}` : ''}`);
    setChatInput('');
  };
  const handleCodexTerminalAction = (action) => {
    setRemoteStatus(`Codex terminal ${action}${codexInput ? `: ${codexInput}` : ''}`);
    setCodexInput('');
  };
`;
if (!content.includes(returnMarker)) throw new Error('return marker missing');
content = content.replace(returnMarker, handlerBlock + returnMarker);
const chatControls = [
  '              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-400">',
  '                <input',
  '                  type="text"',
  '                  value={chatInput}',
  '                  onChange={(event) => setChatInput(event.target.value)}',
  '                  placeholder="ChatGPT prompt..."',
  '                  className="flex-1 min-w-[140px] rounded-full border border-slate-700 bg-slate-950/80 px-3 py-1 text-xs text-slate-200 placeholder:text-slate-500"',
  '                />',
  '                <button',
  '                  onClick={() => handleChatTerminalAction('approve')}',
  '                  className="rounded-full border border-emerald-500 px-3 py-1 uppercase tracking-[0.3em] text-emerald-200"',
  '                >',
  '                  Approve',
  '                </button>',
  '                <button',
  '                  onClick={() => handleChatTerminalAction('deny')}',
  '                  className="rounded-full border border-rose-500 px-3 py-1 uppercase tracking-[0.3em] text-rose-200"',
  '                >',
  '                  Deny',
  '                </button>',
  '                <button',
  '                  onClick={() => handleChatTerminalAction('send')}',
  '                  className="rounded-full border border-cyan-500 px-3 py-1 uppercase tracking-[0.3em] text-cyan-200"',
  '                >',
  '                  Send',
  '                </button>',
  '              </div>',
].join('\r\n');
const codexControls = [
  '              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-400">',
  '                <input',
  '                  type="text"',
  '                  value={codexInput}',
  '                  onChange={(event) => setCodexInput(event.target.value)}',
  '                  placeholder="Codex command..."',
  '                  className="flex-1 min-w-[140px] rounded-full border border-slate-700 bg-slate-950/80 px-3 py-1 text-xs text-slate-200 placeholder:text-slate-500"',
  '                />',
  '                <button',
  '                  onClick={() => handleCodexTerminalAction('approve')}',
  '                  className="rounded-full border border-emerald-400 px-3 py-1 uppercase tracking-[0.3em] text-emerald-200"',
  '                >',
  '                  Approve',
  '                </button>',
  '                <button',
  '                  onClick={() => handleCodexTerminalAction('deny')}',
  '                  className="rounded-full border border-rose-400 px-3 py-1 uppercase tracking-[0.3em] text-rose-200"',
  '                >',
  '                  Deny',
  '                </button>',
  '                <button',
  '                  onClick={() => handleCodexTerminalAction('send')}',
  '                  className="rounded-full border border-cyan-400 px-3 py-1 uppercase tracking-[0.3em] text-cyan-200"',
  '                >',
  '                  Send',
  '                </button>',
  '              </div>',
].join('\r\n');
const chatPattern = '              ))}\r\n            </div>';
const codexPattern = '              ))}\r\n            </div>';
content = content.replace(chatPattern,               ))}\r\n\r\n            </div>);
content = content.replace(codexPattern,               ))}\r\n\r\n            </div>);
fs.writeFileSync(filePath, content, 'utf8');

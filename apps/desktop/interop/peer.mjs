import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';

const showSession = process.argv.includes('--show-session-id');
const defaultExecutable = process.platform === 'darwin'
  ? '/Applications/Tutorio Dev Mode.app/Contents/MacOS/tutorio-desktop'
  : path.join(process.env.LOCALAPPDATA ?? '', 'Tutorio Dev Mode', 'tutorio-desktop.exe');
const [provider, label, executable = defaultExecutable, existingSession] =
  process.argv.slice(2).filter((argument) => argument !== '--show-session-id');
if (!provider || !label || !path.isAbsolute(executable)) {
  process.stderr.write('Usage: node peer.mjs <provider> <reviewer-label> [absolute-path-to-tutorio-desktop.exe] [private-session-id] [--show-session-id]\n');
  process.exit(2);
}

const client = spawn(executable, ['--acp'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
const output = createInterface({ input: client.stdout });
const replies = createInterface({ input: process.stdin });
const pending = new Map();
const offered = new Set();
const emit = (message) => process.stdout.write(JSON.stringify(message) + '\n');
let sequence = 0;
let running = true;

function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error('No ACP response to ' + method));
    }, 8000);
    pending.set(id, { resolve, reject, timeout });
    client.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function close() {
  running = false;
  replies.close();
  client.stdin.end();
}

client.on('error', (error) => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
  close();
});
client.on('exit', () => {
  for (const result of pending.values()) {
    clearTimeout(result.timeout);
    result.reject(new Error('Tutorio ACP process closed.'));
  }
  pending.clear();
  running = false;
  replies.close();
});
output.on('line', (line) => {
  const response = JSON.parse(line);
  const result = pending.get(response.id);
  if (!result) return;
  pending.delete(response.id);
  clearTimeout(result.timeout);
  if (response.error) result.reject(new Error(response.error.message));
  else result.resolve(response.result);
});

try {
  const initialized = await request('initialize', {
    protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'tutorio-peer', version: '1' },
  });
  const options = { cwd: process.cwd(), mcpServers: [] };
  let sessionId = existingSession;
  if (sessionId) {
    if (!initialized.agentCapabilities?.sessionCapabilities?.resume) throw new Error('This Tutorio version does not support resuming a peer session.');
    await request('session/resume', { ...options, sessionId });
  } else {
    ({ sessionId } = await request('session/new', options));
  }
  const identity = await request('tutorio/register_reviewer', { sessionId, provider, label });
  emit({ type: 'connected', reviewerId: identity.reviewerId, label, ...(showSession ? { sessionId } : {}) });
  replies.on('close', close);
  replies.on('line', async (line) => {
    try {
      const { id, answer } = JSON.parse(line);
      if (!offered.has(id) || typeof answer !== 'string') throw new Error('Provide the offered job ID and a text answer.');
      await request('tutorio/complete_review', { sessionId, jobId: id, answer });
      offered.delete(id);
      emit({ type: 'accepted', id });
    } catch (error) {
      emit({ type: 'error', message: error.message });
    }
  });
  while (running) {
    const { job } = await request('tutorio/next_review', { sessionId });
    if (job && !offered.has(job.id)) {
      offered.add(job.id);
      emit({ type: 'review', ...job });
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
} catch (error) {
  if (running) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
} finally {
  close();
}

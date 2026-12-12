import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export class CodexConnection {
  #child;
  #pending = new Map();
  #id = 0;
  #closed = false;
  #exit;
  #resolveExit;

  constructor({ binary, cwd, codexHome, environment, onEvent, onToolCall, onServerRequest, onClose }) {
    this.#exit = new Promise(resolve => { this.#resolveExit = resolve; });
    this.#child = spawn(binary, ['app-server', '--stdio'], {
      cwd,
      env: { ...environment, CODEX_HOME: codexHome },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const close = () => {
      if (this.#closed) return;
      this.#closed = true;
      for (const { reject, timeout } of this.#pending.values()) {
        clearTimeout(timeout);
        reject(new Error('Codex app server disconnected.'));
      }
      this.#pending.clear();
      try { onClose(); } finally { this.#resolveExit(); }
    };
    this.#child.once('error', () => this.#child.kill());
    this.#child.once('close', close);
    this.#child.stdin.on('error', () => this.#child.kill());
    createInterface({ input: this.#child.stdout }).on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.method && message.id !== undefined) {
        if (message.method === 'item/tool/call') {
          void Promise.resolve().then(() => onToolCall(message.params)).then(
            text => this.#toolResult(message.id, true, text),
            error => this.#toolResult(message.id, false, error.message),
          );
        } else if (onServerRequest) {
          void Promise.resolve().then(() => onServerRequest(message.id, message.method, message.params)).then(
            result => { if (!this.#closed && result !== undefined) this.#write({ id: message.id, result }); },
            error => { if (!this.#closed) this.#write({ id: message.id, error: { code: -32000, message: error.message } }); },
          );
        } else {
          this.#write({ id: message.id, error: { code: -32601, message: 'This action is unavailable in repository sessions.' } });
        }
      } else if (message.method) {
        onEvent(message.method, message.params);
      } else {
        const pending = this.#pending.get(message.id);
        if (!pending) return;
        this.#pending.delete(message.id);
        clearTimeout(pending.timeout);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
      }
    });
  }

  #write(message) {
    if (this.#closed) throw new Error('Codex app server disconnected.');
    this.#child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  #toolResult(id, success, text) {
    if (this.#closed) return;
    this.#write({ id, result: { success, contentItems: [{ type: 'inputText', text }] } });
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      if (this.#closed) return reject(new Error('Codex app server disconnected.'));
      const id = ++this.#id;
      const timeout = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Codex did not respond to ${method}.`));
      }, 30_000);
      this.#pending.set(id, { resolve, reject, timeout });
      this.#write({ id, method, params });
    });
  }

  async initialize() {
    await this.request('initialize', { clientInfo: { name: 'agrippa', version: '0.1.0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
    this.#write({ method: 'initialized' });
  }

  stop() {
    this.#child.kill();
  }

  async stopAndWait() {
    this.stop();
    await this.#exit;
  }
}

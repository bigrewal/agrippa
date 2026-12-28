import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand, StopRuntimeSessionCommand } from '@aws-sdk/client-bedrock-agentcore';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { connectWorker } from './transport.mjs';
import { maxRepositoryArchive, workerRepositories } from './protocol.mjs';

export function createAgentCore(env) {
  const agentRuntimeArn = env.AGRIPPA_AGENTCORE_RUNTIME_ARN;
  if (!agentRuntimeArn) return null;
  const name = env.AGRIPPA_AGENTCORE_REPOSITORY;
  const revision = env.AGRIPPA_AGENTCORE_REVISION;
  if (!/^arn:aws(?:-[a-z]+)*:bedrock-agentcore:[a-z0-9-]+:\d{12}:runtime\/[A-Za-z0-9_-]+$/.test(agentRuntimeArn) ||
      !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)?$/.test(name ?? '') || !/^[a-f0-9]{40,64}$/.test(revision ?? '')) {
    throw new Error('Configure an AgentCore runtime ARN, repository name, and pinned Git revision.');
  }
  const client = new BedrockAgentCoreClient({ region: env.AWS_REGION, maxAttempts: 1 });
  const stopping = new Map();
  async function invoke(chat, body, signal) {
    const cmd = new InvokeAgentRuntimeCommand({
      agentRuntimeArn, runtimeSessionId: chat.runtimeSessionId, runtimeUserId: chat.hostedOwner,
      contentType: 'application/json', accept: 'application/json',
      payload: Buffer.from(JSON.stringify({ ...body, sessionId: chat.runtimeSessionId })),
    });
    // Only the service's explicit provisioning conflict guarantees the request
    // was never delivered. Retrying a write after an ambiguous failure could run it twice.
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await client.send(cmd, { abortSignal: signal });
        return JSON.parse(await result.response.transformToString());
      } catch (error) {
        if (error.name !== 'RetryableConflictException' || attempt >= 5) throw error;
        await delay(100 * 2 ** attempt, undefined, { signal });
      }
    }
  }
  function stop(chat) {
    const id = chat.runtimeSessionId;
    if (stopping.has(id)) return stopping.get(id);
    const pending = client.send(new StopRuntimeSessionCommand({
      agentRuntimeArn, runtimeSessionId: id,
    }), { abortSignal: AbortSignal.timeout(8_000) }).catch(error => {
      if (error.name !== 'ResourceNotFoundException') console.error('Could not stop AgentCore session:', error.name);
    }).finally(() => stopping.delete(id));
    stopping.set(id, pending);
    return pending;
  }
  return {
    name, revision,
    async open(chat, config, signal) {
      await stopping.get(chat.runtimeSessionId);
      signal?.throwIfAborted();
      const connectionId = randomUUID();
      const call = (body, abortSignal) => invoke(chat, { ...body, connectionId }, abortSignal);
      const timeout = AbortSignal.timeout(75_000);
      let result;
      try {
        result = await call({ operation: 'open', revision: chat.revision, resume: !!chat.threadId, config },
          signal ? AbortSignal.any([signal, timeout]) : timeout);
      } catch (error) {
        await stop(chat);
        signal?.throwIfAborted();
        console.error('AgentCore session could not start:', error.name);
        throw new Error('Could not start the AgentCore worker. Check the runtime and gateway logs.');
      }
      if (result.ready !== true || !/^[a-f0-9]{40,64}$/.test(result.baseline ?? '')) {
        await stop(chat);
        if (result.error === 'state-missing') throw new Error('This worker’s saved checkout is unavailable. Its transcript is still available in Recent.');
        if (result.error === 'revision-mismatch') throw new Error('This worker no longer serves the pinned repository revision. Start a new chat to use the current revision.');
        throw new Error('AgentCore did not prepare the coding workspace.');
      }
      return { transport: connectWorker(call, () => stop(chat)), baseline: result.baseline };
    },
    async diff(chat) {
      await stopping.get(chat.runtimeSessionId);
      return invoke(chat, { operation: 'diff', baseline: chat.baseline }, AbortSignal.timeout(15_000));
    },
    async attachRepository(chat, repositoryId, archive, signal) {
      const { size } = await stat(archive);
      if (!size || size > maxRepositoryArchive) throw new Error('This repository exceeds the 32 MiB compressed checkout limit.');
      const transfer = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
      let offset = 0;
      try {
        for await (const chunk of createReadStream(archive, { highWaterMark: 384 * 1024, signal: transfer })) {
          const result = await invoke(chat, { operation: 'repository_chunk', repositoryId, offset, data: chunk.toString('base64') }, transfer);
          offset += chunk.length;
          if (result.written !== offset) throw new Error(result.error || 'The worker could not receive the repository.');
        }
        const result = await invoke(chat, { operation: 'repository_checkout', repositoryId, length: offset }, transfer);
        if (result.path !== `${workerRepositories}/${repositoryId}` || !/^[a-f0-9]{40,64}$/.test(result.baseline ?? '')) {
          throw new Error(result.error || 'The worker could not open the repository.');
        }
        return { path: result.path, baseline: result.baseline };
      } catch (error) {
        await invoke(chat, { operation: 'repository_cancel', repositoryId }, AbortSignal.timeout(5_000)).catch(() => {});
        throw error;
      }
    },
    async repositoryDiff(chat, repository) {
      await stopping.get(chat.runtimeSessionId);
      return invoke(chat, { operation: 'repository_diff', repositoryId: repository.id, baseline: repository.baseline }, AbortSignal.timeout(15_000));
    },
    scopeSnapshot(ticket, hostedOwner, signal) {
      const chat = { runtimeSessionId: ticket.scopeRunId, hostedOwner };
      let used = false;
      return {
        async call(tool, args) {
          signal.throwIfAborted();
          used = true;
          const result = await invoke(chat, { operation: 'repository', revision: ticket.revision, tool, args },
            AbortSignal.any([signal, AbortSignal.timeout(50_000)]));
          if (typeof result.text !== 'string') throw new Error(result.error || 'Could not inspect the pinned repository.');
          return result.text;
        },
        close: () => used ? stop(chat) : undefined,
      };
    },
  };
}

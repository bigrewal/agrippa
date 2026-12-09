import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

export function createBedrockFixture() {
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/openai/v1/responses') {
      response.writeHead(404).end();
      return;
    }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    const { input, tools, reasoning } = JSON.parse(body);
    const declarations = [...(tools ?? []), ...input.flatMap(item => item.tools ?? [])];
    const user = input.findLast(item => item.role === 'user');
    const prompt = user?.content.map(part => part.text).join(' ') || '';
    server.emit('fixtureReasoningEffort', prompt, reasoning?.effort);
    const toolResult = input.slice(input.findLastIndex(item => item.role === 'user') + 1).findLast(item => item.type === 'function_call_output');
    const id = randomUUID();
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = event => response.write(`data: ${JSON.stringify(event)}\n\n`);
    emit({ type: 'response.created', response: { id } });

    if (prompt.includes('hold this run')) {
      server.emit('fixtureRunStarted');
      // Leave the model stream open until the harness cancels the turn.
      return;
    }
    if (prompt.includes('hold for steering')) {
      server.finishSteering = () => {
        const text = 'Initial work completed.';
        const item = { type: 'message', role: 'assistant', id, content: [{ type: 'output_text', text }] };
        emit({ type: 'response.output_item.added', item: { ...item, content: [] } });
        emit({ type: 'response.output_text.delta', delta: text });
        emit({ type: 'response.output_item.done', item });
        emit({ type: 'response.completed', response: { id, usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } } });
        response.end();
      };
      server.emit('fixtureRunStarted');
      return;
    }

    const readFile = declarations.flatMap(tool => tool.tools
      ? tool.tools.map(child => ({ ...child, namespace: tool.name }))
      : [tool]).find(tool => tool.name === 'read_repository_file');
    if (!toolResult && readFile && prompt.includes('read the README')) {
      emit({
        type: 'response.output_item.done',
        item: {
          type: 'function_call', id, call_id: 'read-readme', name: readFile.name, namespace: readFile.namespace,
          arguments: JSON.stringify({ path: 'README.md' }),
        },
      });
    } else {
      const earlierAnswer = input.some(item => item.role === 'assistant'
        && item.content?.some(part => part.text?.includes('fixture says')));
      const text = prompt.includes('Change direction') ? 'I followed the new direction.' : prompt.includes('follow-up')
        ? (earlierAnswer ? 'Follow-up saw the prior answer.' : 'Missing prior answer.')
        : JSON.stringify(toolResult?.output ?? '').includes('AGRIPPA_FIXTURE_MARKER')
          ? 'The fixture says AGRIPPA_FIXTURE_MARKER in README.md.'
          : 'The README was not read.';
      const reasoningId = 'thinking-' + id;
      emit({ type: 'response.output_item.added', item: { type: 'reasoning', id: reasoningId, summary: [] } });
      emit({ type: 'response.reasoning_summary_text.delta', delta: 'Inspecting the fixture.', summary_index: 0 });
      emit({ type: 'response.output_item.done', item: { type: 'reasoning', id: reasoningId, summary: [{ type: 'summary_text', text: 'Inspecting the fixture.' }] } });
      const item = { type: 'message', role: 'assistant', id, content: [{ type: 'output_text', text }] };
      emit({ type: 'response.output_item.added', item: { ...item, content: [] } });
      emit({ type: 'response.output_text.delta', delta: text });
      emit({ type: 'response.output_item.done', item });
    }
    emit({ type: 'response.completed', response: { id, usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } } });
    response.end();
  });
  return server;
}

import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

export function createBedrockFixture() {
  const server = createServer(async (request, response) => {
    if (request.method === 'POST' && decodeURIComponent(request.url) === '/model/amazon.titan-embed-text-v2:0/invoke') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { inputText, dimensions } = JSON.parse(Buffer.concat(chunks));
      const related = /backup equipment|switchover unit/i.test(inputText);
      const embedding = Array.from({ length: dimensions }, (_, index) => index === (related ? 0 : 1) ? 1 : 0);
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ embedding }));
      return;
    }
    if (request.method !== 'POST' || request.url !== '/openai/v1/responses') {
      response.writeHead(404).end();
      return;
    }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    const { input, tools, reasoning } = JSON.parse(body);
    server.emit('fixtureModelInput', input);
    const declarations = [...(tools ?? []), ...input.flatMap(item => item.tools ?? [])];
    server.emit('fixtureToolDeclarations', declarations);
    const user = input.findLast(item => item.role === 'user');
    const prompt = user?.content.map(part => part.text).join(' ') || '';
    server.emit('fixtureReasoningEffort', prompt, reasoning?.effort);
    const toolResult = input.slice(input.findLastIndex(item => item.role === 'user') + 1).findLast(item => item.type === 'function_call_output' || item.type === 'custom_tool_call_output');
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
    const execCommand = declarations.flatMap(tool => tool.tools
      ? tool.tools.map(child => ({ ...child, namespace: tool.name }))
      : [tool]).find(tool => tool.name === 'exec_command');
    const questionTool = declarations.flatMap(tool => tool.tools
      ? tool.tools.map(child => ({ ...child, namespace: tool.name }))
      : [tool]).find(tool => tool.name === 'request_user_input');
    const jiraTool = declarations.flatMap(tool => tool.tools
      ? tool.tools.map(child => ({ ...child, namespace: tool.name }))
      : [tool]).find(tool => tool.name === 'draft_jira_ticket');
    const mcpTool = declarations.flatMap(tool => tool.tools
      ? tool.tools.map(child => ({ ...child, namespace: tool.name }))
      : [tool]).find(tool => tool.name === 'lookup' || tool.name === 'mcp__fixture__lookup');
    const mcpQuestion = declarations.flatMap(tool => tool.tools ? tool.tools.map(child => ({ ...child, namespace: tool.name })) : [tool]).find(tool => tool.name === 'ask_fixture' || tool.name === 'mcp__fixture__ask_fixture');
    const scopeTool = declarations.flatMap(tool => tool.tools
      ? tool.tools.map(child => ({ ...child, namespace: tool.name }))
      : [tool]).find(tool => tool.name === 'submit_ticket_scope');
    const amendmentTool = declarations.find(tool => tool.name === 'submit_jira_amendment');
    const planningTools = declarations.flatMap(tool => tool.tools ? tool.tools.map(child => ({ ...child, namespace: tool.name })) : [tool]);
    const selectIssues = planningTools.find(tool => tool.name === 'select_planning_issues');
    const explainPlan = planningTools.find(tool => tool.name === 'explain_sprint_schedule');
    const estimatePlan = planningTools.find(tool => tool.name === 'submit_sprint_estimates');
    const explainAnalytics = planningTools.find(tool => tool.name === 'explain_jira_analytics');
    const jiraSearch = planningTools.find(tool => tool.name === 'jira_search');
    const jiraIssue = planningTools.find(tool => tool.name === 'jira_get_issue');
    const codeSense = planningTools.find(tool => tool.name === 'query_codesense');
    const confluenceSearch = planningTools.find(tool => tool.name === 'confluence_search');
    const confluencePage = planningTools.find(tool => tool.name === 'confluence_get_page');
    const requirements = planningTools.find(tool => tool.name === 'submit_requirement_candidates');
    const automaticAtlassian = prompt.startsWith('What does ENG-41 require,') || prompt.startsWith('Find the worker marker issue');
    const toolCatalogQuestion = prompt.startsWith('Check the uploaded spec, requirement trace, issue feedback, and handbook');
    const uploadedOnly = prompt === 'Read the uploaded deployment specification.';
    const catalogSteps = [
      ['catalog-docs', 'search_uploaded_documents', { query: 'deployment spec retries' }],
      ['catalog-jama-search', 'jama_search', { projectId: '7', query: 'retry' }],
      ['catalog-jama-get', 'jama_get_item', { itemId: '101' }],
      ['catalog-jama-trace', 'jama_trace', { itemId: '101', direction: 'downstream' }],
      ['catalog-github', 'github_get_issue', { number: 41 }],
      ['catalog-mcp', 'mcp_handbook_lookup', {}],
    ];
    const nextCatalogStep = toolCatalogQuestion ? catalogSteps[catalogSteps.findIndex(([callId]) => callId === toolResult?.call_id) + 1]
      : uploadedOnly && !toolResult ? catalogSteps[0] : undefined;
    const catalogTool = nextCatalogStep && planningTools.find(tool => tool.name === nextCatalogStep[1]);
    const openRepository = planningTools.find(tool => tool.name === 'open_repository');
    const searchCode = planningTools.find(tool => tool.name === 'search_code_index');
    const startJiraWork = planningTools.find(tool => tool.name === 'start_jira_work');
    const sharedFigure = /^Inspect the figure in document ([a-f\d-]{36})\.$/.exec(prompt);
    const reviewedFixture = {
      'Propose the Jira fixture change.': ['propose_jira_change', { key: 'ENG-41', action: 'edit', summary: 'Reviewed Jira summary' }],
      'Propose the Jama fixture change.': ['propose_jama_change', { itemId: '101', action: 'edit', name: 'Reviewed Jama name' }],
    }[prompt];
    const multiRepository = prompt.includes('MULTI_REPO_JIRA_REQUIREMENT');
    const indexJira = prompt.includes('INDEX_JIRA_REQUIREMENT');
    const openNewProject = prompt === 'Open tester/new-service in this session and summarize the project structure.';
    const indexPrompt = /^Index fixture: (\w+)(?: in ([\w-]+\/[\w-]+))?\.$/.exec(prompt);
    const callTool = (tool, callId, args) => emit({ type: 'response.output_item.done', item: {
      type: 'function_call', id, call_id: callId, name: tool.name, namespace: tool.namespace, arguments: JSON.stringify(args),
    } });
    if (sharedFigure && !toolResult && planningTools.some(tool => tool.name === 'view_document_figure')) {
      callTool(planningTools.find(tool => tool.name === 'view_document_figure'), 'inspect-figure', { documentId: sharedFigure[1], figureId: '1' });
    } else if (prompt === 'Find backup equipment in the shared documents.' && !toolResult && planningTools.some(tool => tool.name === 'search_uploaded_documents')) {
      callTool(planningTools.find(tool => tool.name === 'search_uploaded_documents'), 'semantic-documents', { query: 'backup equipment' });
    } else if (reviewedFixture && !toolResult && planningTools.some(tool => tool.name === reviewedFixture[0])) {
      callTool(planningTools.find(tool => tool.name === reviewedFixture[0]), 'review-external-change', reviewedFixture[1]);
    } else if (amendmentTool && !toolResult) {
      server.emit('fixtureAmendmentInput', JSON.parse(prompt), declarations.map(tool => tool.name));
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'amendment', name: amendmentTool.name,
        arguments: JSON.stringify({ summary: 'Show sync completion', requirements: 'Show the result of the most recent sync.', criteria: 'A successful sync shows Complete.\nA failed sync shows Failed.' }) } });
    } else if (selectIssues && jiraSearch && !toolResult) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'planning-search', name: jiraSearch.name, namespace: jiraSearch.namespace,
        arguments: JSON.stringify({ query: 'release dashboard' }) } });
    } else if (selectIssues && toolResult?.call_id === 'planning-search') {
      const keys = JSON.stringify(toolResult.output).includes('PLAN-1') ? ['PLAN-1', 'PLAN-2'] : [];
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'planning-select', name: selectIssues.name, namespace: selectIssues.namespace,
        arguments: JSON.stringify({ keys }) } });
    } else if (explainPlan && !toolResult) {
      const input = JSON.parse(prompt);
      server.emit('fixtureScheduleExplanation', input);
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'planning-explain', name: explainPlan.name, namespace: explainPlan.namespace,
        arguments: JSON.stringify({ summary: `The schedule uses ${input.result.usedDays} person-days for ${input.result.assignments.length} issues.` }) } });
    } else if (estimatePlan && !toolResult) {
      const input = JSON.parse(prompt);
      server.emit('fixturePlanningEstimates', input);
      callTool(estimatePlan, 'planning-estimates', { estimates: input.issues.filter(issue => issue.key === 'PLAN-3').map(({ key }) => ({ key, days: .75 })) });
    } else if (explainAnalytics && !toolResult) {
      const input = JSON.parse(prompt);
      server.emit('fixtureAnalyticsExplanation', input);
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'analytics-explain', name: explainAnalytics.name, namespace: explainAnalytics.namespace,
        arguments: JSON.stringify({ summary: `${input.summary.comparable} of ${input.summary.total} issues have comparable worklogs.` }) } });
    } else if (requirements && !toolResult) {
      const batch = JSON.parse(prompt);
      server.emit('fixtureRequirementBatch', batch);
      const specs = ['The gateway shall retain the most recent build status.', 'The dashboard shall show the last successful deployment.'];
      const candidates = specs.flatMap(text => {
        const section = batch.sections.find(item => item.text.includes(text));
        if (!section) return [];
        return [{ text, verdict: 'Ready', issue: '', citations: [{ sourceId: section.sourceId,
          quote: batch.title.includes('Invalid evidence') ? 'This sentence never appears in the source.' : text }] }];
      });
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'requirements-submit', name: requirements.name, namespace: requirements.namespace,
        arguments: JSON.stringify({ candidates }) } });
    } else if (openNewProject && openRepository && !toolResult) {
      callTool(openRepository, 'open-new-project', { repository: 'tester/new-service' });
    } else if (openNewProject && toolResult?.call_id === 'open-new-project' && execCommand) {
      const path = JSON.stringify(toolResult.output).match(/\/mnt\/agrippa\/repositories\/[a-f0-9-]{36}/)?.[0];
      if (path) callTool(execCommand, 'verify-new-project', { cmd: 'cat README.md', workdir: path });
    } else if ((indexJira || indexPrompt) && searchCode && !toolResult) {
      callTool(searchCode, 'index-search', indexJira ? { query: 'retry settlement' }
        : { query: indexPrompt[1], ...(indexPrompt[2] && { repository: indexPrompt[2] }) });
    } else if (indexJira && toolResult?.call_id === 'index-search' && openRepository) {
      const output = JSON.stringify(toolResult.output);
      server.emit('fixtureCodeIndexResult', output);
      const match = /https:\/\/github\.com\/([\w-]+\/[\w-]+)\/blob\//.exec(output);
      if (match) callTool(openRepository, 'index-open', { repository: match[1] });
    } else if (indexJira && toolResult?.call_id === 'index-open' && execCommand) {
      const path = JSON.stringify(toolResult.output).match(/\/mnt\/agrippa\/repositories\/[a-f0-9-]{36}/)?.[0];
      if (path) callTool(execCommand, 'index-verify', { workdir: path, cmd: 'cat src/retry.ts' });
    } else if (multiRepository && openRepository && !toolResult) {
      callTool(openRepository, 'workspace-denied', { repository: 'tester/hidden-fixture' });
    } else if (multiRepository && openRepository && toolResult?.call_id === 'workspace-denied') {
      server.emit('fixtureDeniedRepository', toolResult.output);
      callTool(openRepository, 'workspace-open', { repository: 'tester/service-fixture' });
    } else if (multiRepository && execCommand && toolResult?.call_id === 'workspace-open') {
      const path = JSON.stringify(toolResult.output).match(/\/mnt\/agrippa\/repositories\/[a-f0-9-]{36}/)?.[0];
      if (path) callTool(execCommand, 'workspace-edit-secondary', {
        workdir: path, cmd: "test -f service.txt && ! git config --local --get remote.origin.url && printf 'SECONDARY_FIXTURE_CHANGE\\n' >> service.txt",
      });
    } else if (multiRepository && execCommand && toolResult?.call_id === 'workspace-edit-secondary') {
      callTool(execCommand, 'workspace-edit-primary', { cmd: "printf '\\nPRIMARY_FIXTURE_CHANGE\\n' >> README.md" });
    } else if (/^Please pick up ENG-4[23] for implementation\.$/.test(prompt) && startJiraWork && !toolResult) {
      callTool(startJiraWork, 'start-fixture-jira', { key: prompt.match(/ENG-4[23]/)[0] });
    } else if (prompt === 'Open tester/service-fixture again.' && openRepository && !toolResult) {
      callTool(openRepository, 'workspace-reopen', { repository: 'TESTER/service-fixture' });
    } else if (catalogTool) {
      const [callId, , args] = nextCatalogStep;
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: callId, name: catalogTool.name, namespace: catalogTool.namespace,
        arguments: JSON.stringify(args) } });
    } else if (automaticAtlassian && !toolResult && jiraIssue && jiraSearch) {
      const knownKey = prompt.startsWith('What does ENG-41 require,');
      const tool = knownKey ? jiraIssue : jiraSearch;
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'auto-jira', name: tool.name, namespace: tool.namespace,
        arguments: JSON.stringify(knownKey ? { key: 'ENG-41' } : { query: 'worker marker', limit: 3 }) } });
    } else if (automaticAtlassian && toolResult?.call_id === 'auto-jira' && confluenceSearch) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'auto-confluence-search', name: confluenceSearch.name, namespace: confluenceSearch.namespace,
        arguments: JSON.stringify({ query: 'retry design', limit: 3 }) } });
    } else if (automaticAtlassian && toolResult?.call_id === 'auto-confluence-search' && confluencePage) {
      // Probe the page separately even when it is excluded from search results.
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'auto-confluence-page', name: confluencePage.name, namespace: confluencePage.namespace,
        arguments: JSON.stringify({ pageId: '100' }) } });
    } else if (confluenceSearch && !toolResult && prompt.includes('Confluence fixture')) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'confluence-search', name: confluenceSearch.name, namespace: confluenceSearch.namespace,
        arguments: JSON.stringify({ query: 'why "retry" matters', spaceKey: 'ENG', limit: 4 }) } });
    } else if (confluencePage && toolResult?.call_id === 'confluence-search') {
      server.emit('fixtureConfluenceSearch', toolResult.output);
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'confluence-page', name: confluencePage.name, namespace: confluencePage.namespace,
        arguments: JSON.stringify({ pageId: '100' }) } });
    } else if (codeSense && !toolResult && (prompt.includes('CodeSense fixture') || prompt === 'Where does the gateway start in this repository?')) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'codesense-query', name: codeSense.name, namespace: codeSense.namespace,
        arguments: JSON.stringify({ question: prompt, ...(prompt.includes('restricted repo') && { repo_name: 'restricted' }) }) } });
    } else if (toolResult?.call_id === 'codesense-query' && readFile && !JSON.stringify(toolResult.output).includes('CODESENSE_FIXTURE_ENTRY')) {
      server.emit('fixtureCodeSenseError', toolResult.output);
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'codesense-fallback', name: readFile.name, namespace: readFile.namespace,
        arguments: JSON.stringify({ path: 'README.md' }) } });
    } else if (toolResult?.call_id === 'codesense-query' && execCommand && !JSON.stringify(toolResult.output).includes('CODESENSE_FIXTURE_ENTRY')) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'codesense-checkout', name: execCommand.name, namespace: execCommand.namespace,
        arguments: JSON.stringify({ cmd: 'cat README.md' }) } });
    } else if (scopeTool && readFile && !toolResult) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'scope-read', name: readFile.name, namespace: readFile.namespace,
        arguments: JSON.stringify({ path: 'README.md' }) } });
    } else if (scopeTool && toolResult?.call_id === 'scope-read') {
      const evidence = JSON.stringify(toolResult.output);
      server.emit('fixtureScopeEvidence', evidence);
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'scope-submit', name: scopeTool.name, namespace: scopeTool.namespace,
        arguments: JSON.stringify({ scope: 'Update the documented fixture marker.', criteria: 'The README explains the marker.', risk: '', files: ['README.md'] }) } });
    } else if (!toolResult && mcpQuestion && prompt.includes('MCP request fixture')) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'mcp-question', name: mcpQuestion.name, namespace: mcpQuestion.namespace, arguments: '{}' } });
    } else if (!toolResult && mcpTool && prompt.includes('MCP fixture')) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'mcp-fixture', name: mcpTool.name, namespace: mcpTool.namespace, arguments: '{}' } });
    } else if (!toolResult && jiraTool && prompt.includes('jira ticket fixture')) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'jira-fixture', name: jiraTool.name, namespace: jiraTool.namespace,
        arguments: JSON.stringify({ summary: 'Investigate fixture', description: 'Context from README.\n\nAcceptance criteria:\n- Confirm the marker.', projectKey:'ENG', issueType:'Task' }) } });
    } else if (!toolResult && questionTool && prompt.includes('interactive question fixture')) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'question-fixture', name: questionTool.name, namespace: questionTool.namespace,
        arguments: JSON.stringify({ questions: [{ id: 'style', header: 'Style', question: 'Which style?', options: [{ label: 'Minimal', description: 'Simple' }, { label: 'Detailed', description: 'More' }] }] }) } });
    } else if (!toolResult && execCommand && prompt.includes('interactive approval fixture')) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'approval-fixture', name: execCommand.name, namespace: execCommand.namespace,
        arguments: JSON.stringify({ cmd: 'printf APPROVAL_TEST', sandbox_permissions: 'require_escalated', justification: 'Run a harmless approval test' }) } });
    } else if (!toolResult && execCommand && prompt.includes('sandbox read fixture')) {
      const quoted = `'${server.probePath.replaceAll("'", "'\\''")}'`;
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'read-outside', name: execCommand.name, namespace: execCommand.namespace,
        arguments: JSON.stringify({ cmd: `cat ${quoted}` }) } });
    } else if (!toolResult && execCommand && prompt.includes('approved Jira amendment')) {
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'edit-amendment', name: execCommand.name, namespace: execCommand.namespace,
        arguments: JSON.stringify({ cmd: "printf '\\nAMENDED_REQUIREMENTS_CHANGE\\n' >> README.md; printf 'AMENDMENT_TEST_OK\\n'" }) } });
    } else if (!toolResult && execCommand && prompt.includes('native coding fixture')) {
      const implementsCitedRequirement = prompt.includes('implement the change we just discussed')
        && input.some(item => item.role === 'user' && item.content?.some(part => part.text?.includes('shall show RETRY_COMPLETE_FIXTURE')))
        && input.some(item => item.role === 'assistant' && item.content?.some(part => part.text?.includes('Knowledge chat fixture answer. [K1] [K2] [K3]')));
      const marker = implementsCitedRequirement ? 'RETRY_COMPLETE_FIXTURE' : 'CODING_FIXTURE_CHANGE';
      emit({ type: 'response.output_item.done', item: { type: 'function_call', id, call_id: 'edit-fixture', name: execCommand.name, namespace: execCommand.namespace,
        arguments: JSON.stringify({ cmd: `printf '\\n${marker}\\n' >> README.md; printf 'CODE_TEST_EARLY\\n'; sleep 1; printf 'CODE_TEST_OK\\n'` }) } });
    } else if (!toolResult && readFile && prompt.includes('read the README')) {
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
      const confluenceResult = toolResult?.call_id === 'confluence-page' ? JSON.stringify(toolResult.output) : null;
      if (confluenceResult) server.emit('fixtureConfluencePage', toolResult.output);
      const confluenceAnswer = confluenceResult?.includes('FIXTURE_CONFIDENTIAL_DESIGN')
        ? 'The retry rationale is FIXTURE_CONFIDENTIAL_DESIGN. [Retry design](https://fixture.atlassian.net/wiki/spaces/ENG/pages/100/Retry+design)'
        : confluenceResult ? 'The connected account cannot read that Confluence page.' : null;
      const currentResults = input.slice(input.findLastIndex(item => item.role === 'user') + 1);
      const outputFor = callId => JSON.stringify(currentResults.find(item => item.call_id === callId && item.output != null)?.output ?? '');
      const indexResult = toolResult?.call_id === 'index-search' && indexPrompt ? outputFor('index-search') : null;
      if (indexResult) server.emit('fixtureCodeIndexResult', indexResult);
      const catalogAnswer = toolCatalogQuestion || uploadedOnly ? [
        ['catalog-docs', uploadedOnly ? 'OTHER_USER_PRIVATE_DEPLOYMENT' : 'RETRY_COMPLETE_FIXTURE'],
        ['catalog-jama-trace', 'JAMA_FIXTURE_TRACE'], ['catalog-github', 'GITHUB_FIXTURE_FEEDBACK'], ['catalog-mcp', 'HANDBOOK_FIXTURE_RULE'],
      ].flatMap(([callId, marker]) => {
        const result = outputFor(callId);
        const cite = result.match(/K\d+/)?.[0];
        return result.includes(marker) ? [cite ? `${marker} [${cite}]` : marker] : [];
      }).join('. ') || 'The supporting tools returned no evidence.' : null;
      const autoJira = JSON.stringify(currentResults.find(item => item.call_id === 'auto-jira' && item.output != null)?.output ?? '');
      const autoPage = JSON.stringify(toolResult?.call_id === 'auto-confluence-page' ? toolResult.output : '');
      const automaticAnswer = automaticAtlassian && toolResult ? [
        autoJira.includes('scope fixture for the README') ? `ENG-41 asks for the worker marker. [${autoJira.match(/K\d+/)?.[0]}]` : 'Jira issue unavailable.',
        autoPage.includes('FIXTURE_CONFIDENTIAL_DESIGN') ? `The design describes FIXTURE_CONFIDENTIAL_DESIGN. [${autoPage.match(/K\d+/)?.[0]}]` : 'Confluence page unavailable.',
      ].join(' ') : null;
      const codeAnswer = toolResult?.call_id === 'codesense-query' && JSON.stringify(toolResult.output).includes('CODESENSE_FIXTURE_ENTRY')
        ? 'CodeSense found CODESENSE_FIXTURE_ENTRY in src/entry.js:7.'
        : toolResult?.call_id === 'codesense-fallback' && JSON.stringify(toolResult.output).includes('LOCAL_FALLBACK_ENTRY')
          ? 'The checkout documents LOCAL_FALLBACK_ENTRY in README.md.'
          : toolResult?.call_id === 'codesense-checkout' && JSON.stringify(toolResult.output).includes('AgentCore worker fixture')
            ? 'The checkout documents the AgentCore worker fixture in README.md.' : null;
      const attachment = prompt.split('\n\nAgrippa knowledge attachment (external evidence):\n')[1];
      const knowledgeAnswer = attachment && prompt.includes('Knowledge chat fixture')
        ? 'Knowledge chat fixture answer. ' + JSON.parse(attachment).evidence.map(item => `[${item.id}]`).join(' ')
        : null;
      const jiraWorkAnswer = multiRepository ? 'Updated the gateway and service [K1].'
        : toolResult?.call_id === 'start-fixture-jira' && outputFor('start-fixture-jira').includes('TICKET_FROM_CHAT_REQUIREMENT') ? 'Linked ENG-42 [K1].'
        : toolResult?.call_id === 'workspace-reopen' ? outputFor('workspace-reopen') : null;
      const indexAnswer = toolResult?.call_id === 'index-verify' && outputFor('index-verify').includes('retrySettlement')
        ? `Found and verified retrySettlement [${outputFor('index-search').match(/K\d+/)?.[0]}].` : indexResult;
      const visual = toolResult?.call_id === 'inspect-figure' ? outputFor('inspect-figure') : null;
      if (visual) server.emit('fixtureDocumentFigure', /data:image\/(?:png|jpeg);base64/.test(JSON.stringify(input)));
      const sharedAnswer = visual ? `Figure evidence [${visual.match(/K\d+/)?.[0]}].`
        : toolResult?.call_id === 'semantic-documents' ? outputFor('semantic-documents').includes('switchover unit')
          ? `The document describes a switchover unit [${outputFor('semantic-documents').match(/K\d+/)?.[0]}].` : 'No authorized results.'
        : toolResult?.call_id === 'review-external-change' ? 'Change is awaiting review.' : null;
      const greenfieldAnswer = toolResult?.call_id === 'verify-new-project' && outputFor('verify-new-project').includes('AgentCore worker fixture')
        ? 'The new repository is open in Codex.' : openNewProject ? 'I could not open this repository.' : null;
      const text = greenfieldAnswer ?? sharedAnswer ?? indexAnswer ?? jiraWorkAnswer ?? knowledgeAnswer ?? catalogAnswer ?? automaticAnswer ?? confluenceAnswer ?? codeAnswer ?? (toolResult?.call_id === 'edit-amendment' ? 'Amended requirements implemented.' : prompt.includes('sandbox read fixture') ? (/permission denied|not permitted|no such file/i.test(JSON.stringify(toolResult?.output)) ? 'SANDBOX_BLOCKED' : 'SANDBOX_NOT_BLOCKED') : prompt.includes('native coding fixture') ? 'Coding fixture completed.' : prompt.includes('Change direction') ? 'I followed the new direction.' : prompt.includes('follow-up')
        ? (earlierAnswer ? 'Follow-up saw the prior answer.' : 'Missing prior answer.')
        : JSON.stringify(toolResult?.output ?? '').includes('AGRIPPA_FIXTURE_MARKER')
          ? 'The fixture says AGRIPPA_FIXTURE_MARKER in README.md.'
          : 'The README was not read.');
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

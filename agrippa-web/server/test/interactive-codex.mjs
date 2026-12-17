#!/usr/bin/env node
import { createInterface } from 'node:readline';
if (process.argv[2] === 'mcp' && process.argv[3] === 'logout') process.exit(0);
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let turn, counter = 0, hangInterrupt = false, steerRace = false, goal = null;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({id: message.id, result:{}});
  else if (message.method === 'initialized') continue;
  else if (message.method === 'model/list') send({id: message.id, result:{data:[{model:'grok-4.7', displayName:'Grok', supportedReasoningEfforts:[], defaultReasoningEffort:null}], nextCursor:null}});
  else if (message.method === 'skills/list') send({id:message.id,result:{data:[]}});
  else if (message.method === 'mcpServerStatus/list') send({id:message.id,result:{data:message.params.serverName && message.params.serverName !== 'fixture' ? [] : [{name:'fixture',authStatus:process.env.AGRIPPA_MCP_TEST_CONNECTED === '1' ? 'oAuth' : 'notLoggedIn',runtimeStatus:process.env.AGRIPPA_MCP_TEST_CONNECTED === '1' ? 'connected' : 'authenticationRequired',tools:{}}],nextCursor:null}});
  else if (message.method === 'mcpServer/oauth/login') send({id:message.id,result:{authorizationUrl:'https://example.com/oauth'}});
  else if (message.method === 'config/mcpServer/reload') send({id:message.id,result:{}});
  else if (message.method === 'thread/goal/get') send({id:message.id,result:{goal}});
  else if (message.method === 'thread/goal/set') {
    goal = { objective: message.params.objective || goal?.objective || 'fixture', status: message.params.status || 'active', tokensUsed:0 };
    send({id:message.id,result:{goal}});
    send({method:'thread/goal/updated',params:{threadId:'fixture-thread',turnId:turn,goal}});
  }
  else if (message.method === 'thread/start' || message.method === 'thread/resume') send({id:message.id, result:{thread:{id:'fixture-thread'}, modelProvider:'direct-xai', model:'grok-4.7'}});
  else if (message.method === 'turn/start') {
    turn = `turn-${++counter}`;
    send({id:message.id, result:{turn:{id:turn}}});
    const prompt = message.params.input[0].text;
    const common = {threadId:'fixture-thread', turnId:turn, itemId:'fixture-item'};
    hangInterrupt = prompt.includes('hang interrupt');
    steerRace = prompt.includes('steer race');
    if (prompt.includes('goal continuation fixture')) {
      send({method:'turn/started',params:{threadId:'fixture-thread',turn:{id:turn}}});
      const first = turn;
      setTimeout(() => {
        send({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:first,status:'completed'}}});
        setTimeout(() => {
          turn = `turn-${++counter}`;
          send({method:'turn/started',params:{threadId:'fixture-thread',turn:{id:turn}}});
          send({method:'item/completed',params:{threadId:'fixture-thread',turnId:turn,item:{type:'agentMessage',id:'continued',text:'Continued the goal.'}}});
          goal = { ...goal, status:'complete' };
          send({method:'thread/goal/updated',params:{threadId:'fixture-thread',turnId:turn,goal}});
          send({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:turn,status:'completed'}}});
        },100);
      },100);
    } else if (steerRace) {
      send({method:'turn/started', params:{threadId:'fixture-thread', turn:{id:turn}}});
    } else if (prompt.includes('native activity')) {
      send({method:'thread/tokenUsage/updated', params:{...common, tokenUsage:{total:{inputTokens:123,outputTokens:45}}}});
      send({method:'item/completed', params:{...common, item:{type:'subAgentActivity',id:'subagent-event',agentThreadId:'child-thread',agentPath:'/root/helper',kind:'started'}}});
      send({method:'item/completed', params:{...common, item:{type:'subAgentActivity',id:'subagent-done',agentThreadId:'child-thread',agentPath:'/root/helper',kind:'completed'}}});
      for (const item of [
        { type:'mcpToolCall', id:'mcp-1', server:'fixture', tool:'lookup', status:'inProgress' },
        { type:'collabAgentToolCall', id:'agent-1', tool:'spawnAgent', status:'inProgress' },
        { type:'webSearch', id:'search-1', query:'fixture query' },
        { type:'plan', id:'plan-1', text:'' },
      ]) send({method:'item/started', params:{...common, item}});
      send({method:'item/mcpToolCall/progress', params:{...common, itemId:'mcp-1', message:'Loading fixture'}});
      send({method:'item/plan/delta', params:{...common, itemId:'plan-1', delta:'Inspect the fixture'}});
      send({method:'turn/plan/updated', params:{...common, explanation:'Fixture plan', plan:[{step:'Inspect',status:'inProgress'}]}});
      send({method:'turn/plan/updated', params:{...common, explanation:'Fixture plan', plan:[{step:'Inspect',status:'completed'}]}});
      for (const item of [
        { type:'mcpToolCall', id:'mcp-1', server:'fixture', tool:'lookup', status:'completed' },
        { type:'collabAgentToolCall', id:'agent-1', tool:'spawnAgent', status:'completed' },
        { type:'webSearch', id:'search-1', query:'fixture query' },
        { type:'plan', id:'plan-1', text:'Inspect the fixture' },
      ]) send({method:'item/completed', params:{...common, item}});
      send({method:'turn/completed', params:{threadId:'fixture-thread',turn:{id:turn,status:'completed'}}});
    } else if (prompt.includes('mcp elicitation')) send({id:2000+counter,method:'mcpServer/elicitation/request',params:{threadId:'fixture-thread',turnId:turn,serverName:'fixture',mode:'form',message:'Provide fixture values',requestedSchema:{type:'object',properties:{count:{type:'integer'},secret:{type:'string'}},required:['count','secret']}}});
    else if (prompt.includes('approval')) send({id:2000+counter, method:'item/commandExecution/requestApproval', params:{...common, command:'printf hello', cwd:'/tmp', reason:'Needs permission', availableDecisions:['accept','decline','cancel']}});
    else send({id:2000+counter, method:'item/tool/requestUserInput', params:{...common, isBlocking:true, questions:[{id:'style', header:'Style', question:'Which style?', options:[{label:'Minimal',description:'Simple'},{label:'Detailed',description:'More'}], isOther:true, isSecret:false},{id:'secret', header:'Secret', question:'Secret?', options:null, isSecret:true}]}});
  } else if (message.method === 'turn/steer' && steerRace) {
    send({method:'turn/completed', params:{threadId:'fixture-thread',turn:{id:turn,status:'completed'}}});
    setTimeout(() => send({id:message.id,result:{turnId:turn}}), 100);
  } else if (message.method === 'turn/interrupt') {
    if (hangInterrupt) continue;
    send({id:message.id,result:{}});
    send({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:turn,status:'interrupted'}}});
  } else if (message.method === 'thread/backgroundTerminals/clean') {
    send({id:message.id,result:{}});
  } else if (message.method === 'thread/loaded/list') {
    send({id:message.id,result:{data:['fixture-thread'],nextCursor:null}});
  } else if (message.method === 'thread/backgroundTerminals/list') {
    send({id:message.id,result:{data:[],nextCursor:null}});
  } else if (!message.method && message.id >= 2000) {
    send({method:'serverRequest/resolved',params:{threadId:'fixture-thread',requestId:message.id}});
    send({method:'item/completed',params:{threadId:'fixture-thread',turnId:turn,item:{type:'agentMessage',id:`message-${counter}`,text:message.result?.action ? (message.result.content?.count === 42 ? 'MCP response received.' : 'Invalid MCP response.') : message.result?.answers?.secret?.answers?.[0] === 'private-answer' ? 'Secret received.' : JSON.stringify(message.result)}}});
    send({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:turn,status:'completed'}}});
  }
}

#!/usr/bin/env node
import { createInterface } from 'node:readline';
const emit = item => process.stdout.write(JSON.stringify(item) + '\n');
if (Object.keys(process.env).some(key => key.startsWith('AGRIPPA_JIRA_'))) throw new Error('Jira credentials leaked into Codex environment');
let turn;
for await (const line of createInterface({input:process.stdin})) {
  const message = JSON.parse(line);
  if (message.method === 'initialize') emit({id:message.id,result:{}});
  else if (message.method === 'initialized') continue;
  else if (message.method === 'model/list') emit({id:message.id,result:{data:[{model:'grok-4.7',displayName:'Grok',supportedReasoningEfforts:[],defaultReasoningEffort:null}],nextCursor:null}});
  else if (message.method === 'thread/start') {
    if (!message.params.dynamicTools?.some(tool => tool.name === 'draft_jira_ticket')) throw new Error('Missing Jira draft tool');
    for (const name of ['jira_search', 'jira_get_issue']) if (!message.params.dynamicTools?.some(tool => tool.name === name)) throw new Error(`Missing ${name} tool`);
    emit({id:message.id,result:{thread:{id:'jira-thread'},modelProvider:'direct-xai',model:'grok-4.7'}});
  } else if (message.method === 'turn/start') {
    turn = 'jira-turn';
    emit({id:message.id,result:{turn:{id:turn}}});
    emit({method:'turn/started',params:{threadId:'jira-thread',turn:{id:turn}}});
    emit({id:'jira-read',method:'item/tool/call',params:{threadId:'jira-thread',turnId:turn,tool:'jira_get_issue',arguments:{key:'ENG-123'}}});
  } else if (message.id === 'jira-read') {
    if (!message.result?.success || !JSON.stringify(message.result).includes('Existing issue')) throw new Error('Jira read tool failed');
    emit({id:'jira-call',method:'item/tool/call',params:{threadId:'jira-thread',turnId:turn,tool:'draft_jira_ticket',arguments:{projectKey:'ENG',issueType:'Task',summary:'Investigate repository',description:'Review the code.\n\nAcceptance criteria: document the result.'}}});
  } else if (message.id === 'jira-call') {
    if (!message.result?.success) throw new Error('Draft tool failed');
    emit({method:'item/completed',params:{threadId:'jira-thread',turnId:turn,item:{type:'agentMessage',id:'jira-answer',text:'A draft is ready for review.'}}});
    emit({method:'turn/completed',params:{threadId:'jira-thread',turn:{id:turn,status:'completed'}}});
  }
}

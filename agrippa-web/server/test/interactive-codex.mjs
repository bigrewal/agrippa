#!/usr/bin/env node
import { createInterface } from 'node:readline';
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let turn, counter = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({id: message.id, result:{}});
  else if (message.method === 'initialized') continue;
  else if (message.method === 'model/list') send({id: message.id, result:{data:[{model:'grok-4.7', displayName:'Grok', supportedReasoningEfforts:[], defaultReasoningEffort:null}], nextCursor:null}});
  else if (message.method === 'thread/start' || message.method === 'thread/resume') send({id:message.id, result:{thread:{id:'fixture-thread'}, modelProvider:'direct-xai', model:'grok-4.7'}});
  else if (message.method === 'turn/start') {
    turn = `turn-${++counter}`;
    send({id:message.id, result:{turn:{id:turn}}});
    const prompt = message.params.input[0].text;
    const common = {threadId:'fixture-thread', turnId:turn, itemId:'fixture-item'};
    if (prompt.includes('approval')) send({id:2000+counter, method:'item/commandExecution/requestApproval', params:{...common, command:'printf hello', cwd:'/tmp', reason:'Needs permission', availableDecisions:['accept','decline','cancel']}});
    else send({id:2000+counter, method:'item/tool/requestUserInput', params:{...common, isBlocking:true, questions:[{id:'style', header:'Style', question:'Which style?', options:[{label:'Minimal',description:'Simple'},{label:'Detailed',description:'More'}], isOther:true, isSecret:false},{id:'secret', header:'Secret', question:'Secret?', options:null, isSecret:true}]}});
  } else if (message.method === 'turn/interrupt') {
    send({id:message.id,result:{}});
    send({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:turn,status:'interrupted'}}});
  } else if (!message.method && message.id >= 2000) {
    send({method:'serverRequest/resolved',params:{threadId:'fixture-thread',requestId:message.id}});
    send({method:'item/completed',params:{threadId:'fixture-thread',turnId:turn,item:{type:'agentMessage',id:`message-${counter}`,text:message.result?.answers?.secret?.answers?.[0] === 'private-answer' ? 'Secret received.' : JSON.stringify(message.result)}}});
    send({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:turn,status:'completed'}}});
  }
}

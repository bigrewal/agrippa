import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../session-store.mjs';

const root = await mkdtemp(join(tmpdir(), 'agrippa-edit-history-'));
try {
  const store = new SessionStore(root);
  const metadata = {id:'chat', updatedAt:new Date().toISOString(), activeRunId:null};
  store.save(metadata);
  store.append('chat', {requestId:'first', prompt:'first question'});
  store.append('chat', {requestId:'second', prompt:'original'});
  store.append('chat', {requestId:'second', event:{type:'done', status:'completed'}});
  store.append('chat', {requestId:'replacement', editTransaction:'replacement', prompt:'revised'});
  assert.deepEqual(store.events('chat').filter(r => r.prompt).map(r => r.prompt), ['first question', 'original']);
  metadata.edits = [{previousRequestId:'second', requestId:'replacement'}];
  metadata.activeRunId = 'replacement';
  store.save(metadata);
  assert.deepEqual(store.events('chat').filter(r => r.prompt).map(r => r.prompt), ['first question', 'revised']);
  store.recover(metadata);
  assert(store.events('chat').some(r => r.requestId === 'replacement' && r.event?.status === 'interrupted'));
  assert(!store.events('chat').some(r => r.requestId === 'second'));
  console.log('Passed: edit commit visibility and recovery of interrupted replacements.');
} finally { await rm(root, {recursive:true,force:true}); }

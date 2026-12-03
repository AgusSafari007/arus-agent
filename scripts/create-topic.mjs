// One-off: create the ARUS HCS audit topic with the agent account as
// operator (this also finalises the hollow faucet account), store the topic
// id in .env, submit a genesis entry, and verify it on the mirror node.
import { readFileSync, writeFileSync } from 'node:fs';
import { getConfig } from '../src/config.mjs';
import { createTopic, submitMessage } from '../src/hcs.mjs';

const cfg = getConfig();
if (!cfg.hedera.accountId) { console.error('HEDERA_ACCOUNT_ID not set'); process.exit(1); }
if (cfg.hcs.topicId) { console.log(`topic already set: ${cfg.hcs.topicId} — nothing to do`); process.exit(0); }

const { topicId, txId, status } = await createTopic(cfg);
console.log(`topic created: ${topicId} (tx ${txId}, status ${status})`);

const envPath = new URL('../.env', import.meta.url).pathname;
writeFileSync(envPath, readFileSync(envPath, 'utf8').replace(/^HCS_TOPIC_ID=.*/m, `HCS_TOPIC_ID=${topicId}`));
console.log('HCS_TOPIC_ID written to .env');

const genesis = JSON.stringify({ kind: 'genesis', agent: 'ARUS', account: cfg.hedera.accountId, note: 'ARUS decision ledger opened — every cycle (observation, rationale, guardrail verdict, tx hashes) is appended here.', ts: new Date().toISOString() });
const sub = await submitMessage(cfg, topicId, genesis);
console.log(`genesis message submitted: tx ${sub.txId}, status ${sub.status}, sequence ${sub.sequence}`);

const res = await fetch(`${cfg.hedera.mirrorUrl}/api/v1/topics/${topicId}/messages`);
const data = await res.json();
console.log(`mirror verification: ${data.messages?.length ?? 0} message(s) readable on topic ${topicId}`);

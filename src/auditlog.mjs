// HCS audit-log writer — interface + local fallback.
// Every agent cycle (observation, rationale, guardrail verdict, tx hashes,
// balances) becomes one audit entry. When the Hedera account and HCS topic
// exist, entries are submitted to the topic with the Hiero SDK and become
// the agent's public, tamper-evident decision ledger (PLAN.md §2.5).
// Until then, entries are appended to a local JSONL ledger in the exact
// same shape, marked `hcs: "pending-account"`, so the pipeline — and the
// dashboard feed format — is exercised end-to-end from Day 2.

import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export class AuditLog {
  constructor(cfg) {
    this.cfg = cfg;
    this.dir = join(cfg.root, 'logs');
    mkdirSync(this.dir, { recursive: true });
    this.file = join(this.dir, 'audit.jsonl');
    this.seq = 0;
  }

  // Topic creation delegates to src/hcs.mjs (operator = agent account).
  // The ARUS topic already exists: 0.0.11711462 (created Day 2 via
  // scripts/create-topic.mjs); this stays for completeness/re-creation.
  async createTopic() {
    if (!this.cfg.hedera.accountId) {
      return { created: false, reason: 'no Hedera account yet; topic creation needs the funded agent account' };
    }
    const { createTopic } = await import('./hcs.mjs');
    const r = await createTopic(this.cfg);
    return { created: true, ...r };
  }

  async log(entry) {
    const record = { seq: this.seq++, ts: new Date().toISOString(), ...entry };
    if (this.cfg.hcs.topicId && this.cfg.hedera.accountId) {
      try {
        const { submitMessage } = await import('./hcs.mjs');
        const r = await submitMessage(this.cfg, this.cfg.hcs.topicId, JSON.stringify(record));
        record.hcs = this.cfg.hcs.topicId;
        record.hcsSequence = r.sequence;
        record.hcsTxId = r.txId;
      } catch (e) {
        record.hcs = 'submit-failed: ' + e.message; // local copy below still lands
      }
    } else {
      record.hcs = 'pending-account';
    }
    appendFileSync(this.file, JSON.stringify(record) + '\n');
    return record;
  }
}

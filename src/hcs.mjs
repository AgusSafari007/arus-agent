// HCS helpers — topic creation + message submission via @hashgraph/sdk.
// The operator is the agent account itself (0.0.11711429), created as a
// hollow account by the faucet and finalised by the first transaction
// signed with the agent ECDSA key from .env (never printed).

import { Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';

export function agentPrivateKey(env = process.env) {
  const raw = (env.HEDERA_PRIVATE_KEY || '').trim();
  if (!raw) throw new Error('HEDERA_PRIVATE_KEY missing in .env');
  const hex = raw.startsWith('0x') ? raw.slice(2) : raw;
  // DER-encoded ECDSA keys start with 302e020100300506032b657004220420 (96 bytes total)
  if (/^30(2e|30)0201/.test(hex)) return PrivateKey.fromStringDer(raw);
  if (/^[0-9a-fA-F]{64}$/.test(hex)) return PrivateKey.fromStringECDSA(hex);
  return PrivateKey.fromString(raw); // let the SDK decide (ed25519 etc.)
}

export function hederaClient(cfg, env = process.env) {
  const key = agentPrivateKey(env);
  const derivedEvm = '0x' + key.publicKey.toEvmAddress();
  if (derivedEvm.toLowerCase() !== (env.HEDERA_EVM_ADDRESS || '').toLowerCase()) {
    throw new Error('agent key does not match HEDERA_EVM_ADDRESS in .env — refusing to operate');
  }
  const client = cfg.hedera.network === 'mainnet' ? Client.forMainnet() : Client.forTestnet();
  client.setOperator(cfg.hedera.accountId, key);
  return client;
}

export async function createTopic(cfg, env = process.env, memo = 'ARUS decision ledger — ETHGlobal Agentic Markets') {
  const client = hederaClient(cfg, env);
  try {
    const tx = await new TopicCreateTransaction().setTopicMemo(memo).execute(client);
    const receipt = await tx.getReceipt(client);
    return { topicId: receipt.topicId.toString(), txId: tx.transactionId.toString(), status: receipt.status.toString() };
  } finally {
    client.close();
  }
}

export async function submitMessage(cfg, topicId, message, env = process.env) {
  const client = hederaClient(cfg, env);
  try {
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).execute(client);
    const receipt = await tx.getReceipt(client);
    return { txId: tx.transactionId.toString(), status: receipt.status.toString(), sequence: receipt.topicSequenceNumber?.toString() };
  } finally {
    client.close();
  }
}

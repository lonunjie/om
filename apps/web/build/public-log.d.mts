import type { DigestEntry, verifyLog } from "./digest-log.mjs";
export interface Receipt {
  log: string; version: string; uuid: string; logIndex: number; integratedTime: number; logID: string; body: string; signedEntryTimestamp: string;
  inclusionProof: { checkpoint: string; hashes: string[]; logIndex: number; rootHash: string; treeSize: number };
}
export declare const LOGS: string[];
export declare const RECEIPTS: string;
export declare const REKOR_KEY: string;
export declare function proposal(entry: DigestEntry, pub: string): { apiVersion: string; kind: string; spec: { data: { content: string }; signature: { format: string; content: string; publicKey: { content: string } } } };
export declare function checkReceipt(receipt: Receipt, entry: DigestEntry, pub: string, rekorKey?: string): void;
export declare function signedLines(logFile: string, trust?: Parameters<typeof verifyLog>[1]): { log: string; entry: DigestEntry; pub: string }[];
export declare function verifyReceipts(logs?: string[], file?: string): { ok: boolean; errors: string[]; missing: string[]; total: number };
export declare function publish(logs?: string[], file?: string, send?: (url: string, init?: RequestInit) => Promise<Response>): Promise<void>;
export declare function readCheckpoint(checkpoint: string, rekorKey?: string): { origin: string; size: number; root: Buffer };

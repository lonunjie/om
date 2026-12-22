export declare const SIGNING: string[];
export declare const OBSERVATION_DOMAIN: string;
export declare const SOURCE: string;
export interface Observation {
  type: string; distribution: string; version: string; commit: string; releaseDigest: string; sha256sumsDigest: string;
  logId: string; logIndex: number; checkpoint: string; observedAt: string; signatures?: { alg: string; keyId: string; sig: string }[];
}
export interface MonitorState { version?: number; rekor?: { treeID: string; size: number; root: string; checkpoint: string }; logs?: Record<string, string[]>; seen?: Record<string, string> }
export declare function consistent(first: number, firstRoot: Buffer, second: number, secondRoot: Buffer, path: Buffer[]): boolean;
export declare function keygen(): { privatePem: string; publicPem: string };
export declare function signObservation(observation: Observation, privatePem: string): Observation;
export declare function verifyObservation(observation: Observation, publicPem: string): boolean;
export declare function reader(from: string, send?: typeof fetch): (name: string) => Promise<string | undefined>;
export declare function run(o: {
  read: (name: string) => Promise<string | undefined>; state?: MonitorState; privatePem?: string | undefined;
  send?: (url: string, init?: RequestInit) => Promise<Response>; now?: number; rekorKey?: string; trust?: unknown;
}): Promise<{ state: Required<Omit<MonitorState, "rekor">> & Pick<MonitorState, "rekor">; observations: Observation[]; alarms: string[]; notes: string[] }>;
export declare function init(target: string, o: { commit: string; template?: string }): { dir: string; keyFile: string };

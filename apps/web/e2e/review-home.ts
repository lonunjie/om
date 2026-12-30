// The local reference Home with review and tester links on (ADR-0461), for test-link.spec.ts: `node e2e/review-home.ts <port>`, with
// OM_ADMISSION set to the owner's admission hash.
import { startHome } from "../../../infra/cloudflare-home/test/harness.ts";

const home = await startHome({ port: Number(process.argv[2]), vars: { OM_REVIEW: "1", OM_ADMISSION: process.env["OM_ADMISSION"] ?? "" } });
process.stdout.write(`om review Home listening on ${home.url}\n`);
const stop = (): void => { void home.dispose().finally(() => { process.exit(0); }); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

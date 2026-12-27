import { recoverHostReviews, stopHostReviews } from "./hostReview.js";
import { resolve } from "node:path";
import { abortAllActiveRuns, recoverStaleRuns } from "./chat.js";
import { closeAllDatabases } from "./db.js";
import { abortAllDirectRuns, recoverStaleDirectRuns } from "./direct.js";
import { initLogger, logInfo } from "./logger.js";
import { stopAllRemoteBridges } from "./remoteBridge.js";
import { bindReviewChannel, defaultSocketPath, startUnixServer } from "./server.js";

async function main(): Promise<void> {
  const rawDataDir = process.argv[2];
  if (!rawDataDir) {
    process.stderr.write("Usage: relayd <dataDir> [socketPath]\n");
    process.exit(1);
  }
  const dataDir = resolve(rawDataDir);
  const socketPath = process.argv[3] ? resolve(process.argv[3]) : defaultSocketPath(dataDir);

  process.on("message",(data:{reviewKey?:string})=>{
    if (data.reviewKey) bindReviewChannel(data.reviewKey);
  });
  initLogger(dataDir);
  recoverHostReviews(dataDir);
  const recovered = recoverStaleRuns(dataDir);
  const recoveredDirect = recoverStaleDirectRuns(dataDir);
  const instance = await startUnixServer(dataDir, socketPath);
  logInfo("system.start", {
    node: process.versions.node,
    socketPath: instance.socketPath,
    recovered,
    recoveredDirect,
  });
  process.stdout.write(`READY ${instance.socketPath}\n`);

  const shutdown = async () => {
    try {
      stopHostReviews();
      const abortedRuns = abortAllActiveRuns();
      const abortedDirect = abortAllDirectRuns();
      const stoppedBridges = await stopAllRemoteBridges();
      logInfo("system.shutdown", { abortedRuns, abortedDirect, stoppedBridges });
      await instance.close();
      closeAllDatabases();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

void main();

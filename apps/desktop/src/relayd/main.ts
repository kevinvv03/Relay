import { recoverHostReviews, stopHostReviews } from "./hostReview.js";
import { resolve } from "node:path";
import { abortAllActiveRuns, recoverStaleRuns } from "./chat.js";
import { closeAllDatabases } from "./db.js";
import { abortAllDirectRuns, recoverStaleDirectRuns } from "./direct.js";
import { initLogger, logInfo } from "./logger.js";
import { stopAllRemoteBridges } from "./remoteBridge.js";
import { bindReviewChannel, defaultSocketPath, startQuestions, startUnixServer } from "./server.js";
import { acquireScheduler } from "./work/questionResources.js";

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
  // Own the data directory before recovery or replacing the socket file.
  const unlock=acquireScheduler(dataDir);
  initLogger(dataDir);
  recoverHostReviews(dataDir);
  const recovered = recoverStaleRuns(dataDir);
  const recoveredDirect = recoverStaleDirectRuns(dataDir);
  const instance = await startUnixServer(dataDir, socketPath);
  let stopQuestions:(()=>void)|undefined;
  try {stopQuestions=startQuestions(dataDir);}
  catch {logInfo("question.start.unavailable",{},dataDir);}
  logInfo("system.start", {
    node: process.versions.node,
    socketPath: instance.socketPath,
    recovered,
    recoveredDirect,
  });
  process.stdout.write(`READY ${instance.socketPath}\n`);

  let stopping=false;
  const shutdown = async () => {
    if (stopping) return;
    stopping=true;
    try {
      stopQuestions?.();
      stopHostReviews();
      const abortedRuns = abortAllActiveRuns();
      const abortedDirect = abortAllDirectRuns();
      const stoppedBridges = await stopAllRemoteBridges();
      logInfo("system.shutdown", { abortedRuns, abortedDirect, stoppedBridges });
      await instance.close();
      closeAllDatabases();
      unlock();
    } finally {
      process.exit(0);
    }
  };
  process.on("disconnect", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

void main();

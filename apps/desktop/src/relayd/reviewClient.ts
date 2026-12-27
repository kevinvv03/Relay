// Run in the source workspace. Reconnect with the same session, request id and stdin.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { homedir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";

const socketPath = process.env.RELAY_SOCKET || join(homedir(),"Library","Application Support","Relay","relayd.sock");
function rpc(method:"review.request" | "review.ack", params:object) {
  return new Promise<{id:string;state:string;report:string}>((resolve,reject)=>{
    const socket = createConnection(socketPath);
    socket.setTimeout(10000,()=>socket.destroy(new Error("Relay timeout")));
    socket.setEncoding("utf8");
    socket.once("error",reject);
    socket.once("close",()=>reject(new Error("Relay disconnected")));
    socket.once("connect",()=>socket.write(JSON.stringify({id:1,method,params})+"\n"));
    let line = "";
    socket.on("data",chunk=>{
      line+=chunk;
      if (!line.includes("\n")) return;
      socket.end();
      try {
        const response = JSON.parse(line);
        if (response.error) throw new Error(response.error.message);
        resolve(response.result);
      } catch(e) { reject(e); }
    });
  });
}

export async function collectReview(
  source: string, command: string, requirement: string,
  deliver: (text: string, failed: boolean) => Promise<void>,
  signal?: AbortSignal, call = rpc,
) {
  const token = createHash("sha256").update(JSON.stringify([source,command])).digest("hex");
  const params = {token, workspace:process.cwd(), requirement:requirement.trim(),
    expectedDigest:process.env.RELAY_REVIEW_DIGEST};
  for (let i=0;i<600;i++) {
    signal?.throwIfAborted();
    const result = await call("review.request",params);
    signal?.throwIfAborted();
    if (result.state === "delivered") return deliver("Already delivered", false);
    if (["done","declined","failed"].includes(result.state)) {
      await deliver(result.report, result.state !== "done");
      await call("review.ack",{id:result.id,token});
      return;
    }
    await pause(1000, undefined, {signal});
  }
  throw new Error("Reconnect with this session and request id to collect the report");
}

async function main() {
  const source = process.env.RELAY_SOURCE_SESSION || process.env.CODEX_THREAD_ID;
  const command = process.argv[2];
  if (!source || source.length < 24 || !command)
    throw new Error("Set a unique RELAY_SOURCE_SESSION and pass a stable request id. Read requirements from stdin.");
  await collectReview(source, command, readFileSync(0,"utf8"), async (text, failed) => {
    await new Promise<void>((resolve,reject)=>process.stdout.write(text+"\n",e=>e?reject(e):resolve()));
    if (failed) process.exitCode=1;
  });
}

if (import.meta.main) void main().catch(err=>{ console.error(String(err)); process.exitCode=1; });

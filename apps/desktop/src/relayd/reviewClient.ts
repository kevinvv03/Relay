// Run in the source workspace. Reconnect with the same session, request id and stdin.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { homedir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";

const socketPath = process.env.RELAY_SOCKET || join(homedir(),"Library","Application Support","Relay","relayd.sock");
function rpc(method:string,params:object) {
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

async function main() {
  const source = process.env.RELAY_SOURCE_SESSION || process.env.CODEX_THREAD_ID;
  const command = process.argv[2];
  if (!source || source.length < 24 || !command)
    throw new Error("Set a unique RELAY_SOURCE_SESSION and pass a stable request id. Read requirements from stdin.");
  const token = createHash("sha256").update(JSON.stringify([source,command])).digest("hex");
  const params = {token,workspace:process.cwd(),requirement:readFileSync(0,"utf8").trim()};
  for (let i=0;i<600;i++) {
    const result = await rpc("review.request",params);
    if (result.state === "delivered") { process.stdout.write("Already delivered\n"); return; }
    if (["done","declined","failed"].includes(result.state)) {
      await new Promise<void>((resolve,reject)=>process.stdout.write(result.report+"\n",e=>e?reject(e):resolve()));
      await rpc("review.ack",{id:result.id,token});
      if (result.state !== "done") process.exitCode=1;
      return;
    }
    await pause(1000);
  }
  throw new Error("Reconnect with this session and request id to collect the report");
}
void main().catch(err=>{ console.error(String(err)); process.exitCode=1; });

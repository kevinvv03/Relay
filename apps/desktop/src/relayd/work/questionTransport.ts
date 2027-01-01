import { callOpenAiCompatibleStream } from "../transports/httpSse.js";
import type { Stored, Target } from "./questionStore.js";

type Hooks={
  beforeSend:()=>void;
  headers:(status:number)=>void;
  output:(text:string)=>void;
};

// Deliberately construct the entire wire input here. Do not reuse a group
// prompt, native session, context builder, attachment or local tool.
export function invokeQuestion(row:Stored,target:Target,key:string,signal:AbortSignal,hooks:Hooks) {
  return callOpenAiCompatibleStream({
    endpoint:target.endpoint,
    protocol:target.protocol==="anthropic_messages" ? "anthropic_messages" : "openai_chat",
    model:row.model,apiKey:key,signal,
    messages:[{role:"user",content:row.content}],
    maxRetries:0,maxTokens:2048,redirect:"error",
    onInput(input) {
      const [message]=input.messages;
      if (input.messages.length!==1 || message.role!=="user" || message.content!==row.content ||
          message.imageCount || input.resumed || signal.aborted) throw Error("实际输入与收件内容不一致");
      hooks.beforeSend();
    },
    onResponse:hooks.headers,
    onDelta:text=>{if (text.trim()) hooks.output(text);},
  });
}

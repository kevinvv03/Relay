import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

// No commands or flags from model output, remote messages or shell strings.
// The desktop user confirms the exact local test runner before execution.
export function testCommand(root:string) {
  if (existsSync(join(root,"pom.xml"))) return ["mvn","-o","test"];
  if (["pytest.ini","pyproject.toml","setup.py"].some(name=>existsSync(join(root,name))))
    return ["python3","-m","pytest","-q"];
  return ["node","--test","--test-reporter=tap"];
}

export type TestResult = {status:"passed"|"failed"|"error"; detail:string; exitCode:number|null; command:string; environment:string};

export function runTests(root:string,command:string[],onStart:(child:ChildProcess)=>void,stop:(child:ChildProcess)=>void) {
  return new Promise<TestResult>(resolve=>{
    const [bin,...args] = command;
    const environment = process.platform + "/" + process.arch;
    let tail = "", timeout = false, unavailable = false;
    const child = spawn(bin,args,{cwd:root,detached:true,shell:false,stdio:["ignore","pipe","pipe"],
      env:{PATH:process.env.PATH,HOME:process.env.HOME,LANG:process.env.LANG,JAVA_HOME:process.env.JAVA_HOME,CI:"1"}});
    onStart(child);
    const timer = setTimeout(()=>{ timeout=true; stop(child); },180000);
    // Keep a bounded tail for test counts. Never forward arbitrary console output.
    child.stdout.setEncoding("utf8").on("data",data=>{tail=(tail+data).slice(-32000);});
    child.stderr.resume();
    child.once("error",()=>{unavailable=true;});
    child.once("close",code=>{
      clearTimeout(timer);
      const passed = bin === "node" ? /^# pass ([1-9]\d*)$/m.test(tail) :
        bin === "python3" ? /\b[1-9]\d* passed\b/.test(tail) :
        [...tail.matchAll(/Tests run: (\d+), Failures: 0, Errors: 0, Skipped: (\d+)/g)]
          .some(m=>Number(m[1])>Number(m[2]));
      const status = timeout || unavailable || code === null ? "error" : code !== 0 ? "failed" : passed ? "passed" : "error";
      const detail = [command.join(" "),environment,timeout ? "超时" : unavailable ? "无法启动" :
        "退出码 " + (code ?? "未知"),code === 0 && !passed ? "未确认有测试通过" : ""].filter(Boolean).join(" · ");
      resolve({status,detail,exitCode:code,environment,command:command.join(" ")});
    });
  });
}

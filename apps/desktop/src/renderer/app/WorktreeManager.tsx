import { useEffect, useState } from "react";
import { GitBranch, RefreshCw } from "lucide-react";

type Inventory = Awaited<ReturnType<typeof window.relay.listWorktrees>>;
type Check = Awaited<ReturnType<typeof window.relay.inspectWorktree>> & {id:string};

const labels:Record<string,string> = {
  accepted:"已验收",failed:"失败",stopped:"已结束",running:"进行中",awaiting_accept:"待验收",paused:"已暂停",
};
const metrics = [
  ["conversations","完成对话"],["reviewed","复核有结论"],["accepted","用户验收"],["retries","纠正与重试"],
] as const;

export function WorktreeManager() {
  const [data,setData]=useState<Inventory>();
  const [check,setCheck]=useState<Check>();
  const [pending,setPending]=useState("");
  const [notice,setNotice]=useState("");
  const [error,setError]=useState("");

  useEffect(()=>{
    let active=true;
    void window.relay.listWorktrees().then(value=>{if(active) setData(value);},
      () => {if(active) setError("无法加载任务，请刷新");});
    return ()=>{active=false;};
  },[]);

  async function run(id:string,stamp?:string) {
    setPending(id || "refresh");
    setNotice("");
    setError("");
    setCheck(undefined);
    try {
      if(id && !stamp) setCheck({id,...await window.relay.inspectWorktree(id)});
      else {
        if(stamp) {
          await window.relay.removeWorktree(id,stamp);
          setNotice("已移除工作树，分支已保留");
        }
        setData(await window.relay.listWorktrees());
      }
    } catch (err) {setError(err instanceof Error ? err.message : "请刷新后重试");}
    finally {setPending("");}
  }

  return <section className="tree-manager">
    <header><h3>群聊任务</h3>
      <button disabled={!!pending} onClick={()=>void run("")}><RefreshCw size={14}/>刷新</button>
    </header>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {data && <>
      <dl>{metrics.map(([key,label])=><div key={key}>
        <dt title={key==="retries"?"负责人补全计划或复核信息、重试独立审查":undefined}>{label}</dt>
        <dd>{data.stats[key]}</dd>
      </div>)}</dl>
      <h3>独立工作树 · {data.rows.length}</h3>
      {!data.rows.length && <p>暂无独立工作树</p>}
      {data.rows.map(row=>{
        const result=check?.id===row.id ? check : undefined;
        const reason=result?.reason || row.reason;
        return <article key={row.id}>
          <header><b>{row.group}</b><small>{labels[row.state] || row.state}</small></header>
          {row.title && <div>{row.title}</div>}
          <small><GitBranch size={12}/> relay/{row.id}</small>
          <details>
            <summary>查看目录</summary>
            {row.project && <p>项目 {row.project}</p>}
            <p>工作树 {row.path}</p>
          </details>
          {reason ? <small>{reason} · 已保留</small> : result?.stamp ?
            <div className="tree-confirm">
              <span>版本 {result.head?.slice(0,8)} 已合入，移除目录并保留分支？</span>
              <button onClick={()=>setCheck(undefined)}>取消</button>
              <button className="danger" onClick={()=>void run(row.id,result.stamp)}>确认移除</button>
            </div> :
            <button disabled={!!pending} onClick={()=>void run(row.id)}>
              {pending===row.id?"正在检查…":"检查能否移除"}
            </button>}
        </article>;
      })}
    </>}
  </section>;
}

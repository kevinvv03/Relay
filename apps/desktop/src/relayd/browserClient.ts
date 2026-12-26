import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { isIPv4 } from "node:net";

export function isPrivateLan(ip:string) {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

type Bundle = {origin:string; files:Record<string,string>};
let cached:Bundle | null | undefined;

// The desktop ships a manifest of exact paths. No HTTP request is joined
// against a filesystem directory, including the desktop application's UI.
function bundle():Bundle | null {
  if (cached !== undefined) return cached;
  try {
    const manifest = new URL("./mobile-web.json",import.meta.url);
    const payload = JSON.parse(readFileSync(manifest,"utf8")) as Bundle;
    if (!payload?.files?.["/connect"]) return cached=null;
    return cached=payload;
  } catch {
    return cached=null;
  }
}

export function hasBrowserClient() { return Boolean(bundle()); }

export function serveBrowserClient(path:string, res:ServerResponse) {
  const files = bundle()?.files;
  if (!files || !Object.hasOwn(files,path)) return false;
  const type = path === "/connect" ? "text/html; charset=utf-8" :
    path.endsWith(".ttf") ? "font/ttf" : path.endsWith(".png") ? "image/png" :
    path.endsWith(".js") ? "text/javascript; charset=utf-8" : "";
  if (!type) return false;
  res.writeHead(200,{
    "Content-Type":type,
    "Cache-Control":"no-store",
    "Referrer-Policy":"no-referrer",
    "X-Content-Type-Options":"nosniff",
    "X-Frame-Options":"DENY",
    "Cross-Origin-Resource-Policy":"same-origin",
    "Permissions-Policy":"camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(Buffer.from(files[path],"base64"));
  return true;
}

// Never derive the web application origin from a customizable tunnel URL.
// Only a trusted deployment selected when packaging may receive the fragment.
export function cloudBrowserLink(pairUri:string, configured=bundle()?.origin) {
  if (!configured) return "";
  try {
    const site = new URL(configured);
    if (site.protocol!=="https:" || site.origin!==configured || !pairUri.startsWith("relay://pair?")) return "";
    const service = new URL(new URL(pairUri).searchParams.get("relay") ?? "");
    if (!["wss:","https:"].includes(service.protocol) || service.username || service.password) return "";
    return site.origin + "/#relay-cloud=" + encodeURIComponent(pairUri);
  } catch { return ""; }
}

type BrowserDevice = {id:string; name:string; createdAt:string; lastSeenAt:string; expiresAt:number; origin:string};

// Browser grants are memory-only and bound to the bridge instance, page
// origin and an absolute lifetime. Restarting or stopping invalidates them.
export class BrowserDevices {
  private grants=new Map<string,BrowserDevice>();

  add(hash:string,id:string,name:string,origin:string) {
    const now=new Date().toISOString();
    this.grants.set(hash,{id,name:"浏览器 · "+name,origin,createdAt:now,lastSeenAt:now,expiresAt:Date.now()+8*3600*1000});
  }

  verify(hash:string,origin:string) {
    const device=this.grants.get(hash);
    if (!device || device.origin!==origin) return null;
    if (device.expiresAt<=Date.now()) {
      this.grants.delete(hash);
      return null;
    }
    device.lastSeenAt=new Date().toISOString();
    return {id:device.id,name:device.name};
  }

  list() {
    const visible=[];
    for (const [hash,device] of this.grants) {
      if (device.expiresAt<=Date.now()) this.grants.delete(hash);
      else {
        const {id,name,createdAt,lastSeenAt}=device;
        visible.push({id,name,createdAt,lastSeenAt,browser:true});
      }
    }
    return visible;
  }

  revoke(id:string) {
    for (const [hash,d] of this.grants) {
      if (d.id===id) return this.grants.delete(hash);
    }
    return false;
  }
}

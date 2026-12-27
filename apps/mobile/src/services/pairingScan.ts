type ScanActions = {
  busy: (value: boolean) => void;
  tunnel: (uri: string) => Promise<void>;
  native: (url: string, code: string) => Promise<void>;
  confirmBrowser: (address: string, link: string) => void;
  explain: (message: string) => void;
};

const invalid = "未识别到有效的 Relay 配对二维码";
const useBrowser = "请在电脑上选择「浏览器扫码」，再用手机相机扫码";
const privateHost = /^http:\/\/((?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}):([1-9]\d{0,4})$/;

function lanAddress(origin: string) {
  const match = privateHost.exec(origin);
  if (!match || Number(match[2])>65535) return "";
  const octets = match[1]!.split(".");
  if (octets.some(part=>String(Number(part))!==part || Number(part)>255)) return "";
  return match[1]+":"+match[2];
}

export async function routePairingScan(source: string, platform: string, actions: ScanActions) {
  const raw = source.trim();
  actions.busy(true);
  try {
    if (raw.startsWith("relay://pair?")) {
      await actions.tunnel(raw);
      return;
    }
    const web = /^(http:\/\/[^/]+)\/connect#relay-lan=\d{6}$/.exec(raw);
    if (web) {
      const address = lanAddress(web[1]!);
      if (!address) return actions.explain(invalid);
      // The user must recognize the computer and confirm before leaving the app.
      return actions.confirmBrowser(address, raw);
    }
    if (raw.startsWith("https://") && raw.includes("/#relay-cloud=")) {
      return actions.explain("请用系统相机扫描网页二维码，或选择「应用扫码」");
    }
    let invite: {url?: unknown; code?: unknown} | null;
    try {
      invite = JSON.parse(raw);
    } catch {
      return actions.explain(invalid);
    }
    if (typeof invite?.url !== "string" || typeof invite.code !== "string" ||
        !/^\d{6}$/.test(invite.code) || !lanAddress(invite.url)) {
      return actions.explain(invalid);
    }
    if (platform === "android") return actions.explain(useBrowser);
    await actions.native(invite.url, invite.code);
  } catch {
    actions.explain("配对失败，请检查电脑是否在线并重新扫码");
  } finally {
    actions.busy(false);
  }
}

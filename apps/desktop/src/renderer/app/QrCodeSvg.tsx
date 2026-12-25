import { useMemo } from "react";
import qrcode from "qrcode-generator";

/**
 * Pure local QR code SVG renderer using qrcode-generator (zero network calls).
 * Always renders dark modules on a pure white quiet-zone background so phone
 * cameras scan reliably in both light and dark desktop themes.
 */
export function QrCodeSvg({
  value,
  size = 188,
  quietZone = 3,
}: {
  value: string;
  size?: number;
  quietZone?: number;
}) {
  const pathData = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value, "Byte");
    qr.make();
    const count = qr.getModuleCount();
    const total = count + quietZone * 2;
    const parts: string[] = [];
    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (qr.isDark(r, c)) {
          parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
        }
      }
    }
    return { total, d: parts.join("") };
  }, [value, quietZone]);

  return (
    <svg
      role="img"
      aria-label="配对二维码"
      width={size}
      height={size}
      viewBox={`0 0 ${pathData.total} ${pathData.total}`}
      shapeRendering="crispEdges"
      className="remote-qr-svg"
    >
      <rect width={pathData.total} height={pathData.total} fill="#ffffff" />
      <path d={pathData.d} fill="#18181b" />
    </svg>
  );
}

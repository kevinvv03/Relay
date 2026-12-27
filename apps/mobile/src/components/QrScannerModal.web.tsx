// Pairing on the web uses a pasted URI. Avoid loading the native camera's QR worker.
export function QrScannerModal(_props: {
  visible: boolean;
  onClose: () => void;
  onScanned: (data: string) => void;
}) {
  return null;
}

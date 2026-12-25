import { useRef } from "react";
import { CameraView, useCameraPermissions } from "expo-camera";
import { Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";

export function QrScannerModal({
  visible,
  onClose,
  onScanned,
}: {
  visible: boolean;
  onClose: () => void;
  onScanned: (data: string) => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const lockedRef = useRef(false);

  if (!visible) return null;

  if (Platform.OS === "web") {
    return null;
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View style={styles.root}>
        {!permission?.granted ? (
          <View style={styles.center}>
            <Text style={styles.title}>需要相机权限</Text>
            <Text style={styles.sub}>用于扫描桌面端 Relay 显示的配对二维码</Text>
            <Pressable
              style={styles.primaryBtn}
              onPress={() => void requestPermission()}
            >
              <Text style={styles.primaryBtnText}>允许使用相机</Text>
            </Pressable>
            <Pressable style={styles.cancelBtn} onPress={onClose}>
              <Text style={styles.cancelBtnText}>取消</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.cameraWrap}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={({ data }) => {
                if (lockedRef.current || !data) return;
                lockedRef.current = true;
                onScanned(data);
                setTimeout(() => {
                  lockedRef.current = false;
                }, 1200);
              }}
            />
            <View style={styles.overlay}>
              <Text style={styles.overlayHint}>对准桌面端二维码自动配对</Text>
              <View style={styles.frame} />
              <Pressable style={styles.closePill} onPress={onClose}>
                <Text style={styles.closePillText}>关闭</Text>
              </Pressable>
            </View>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#000000",
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
    backgroundColor: "#11131a",
    gap: 12,
  },
  title: {
    color: "#ffffff",
    fontSize: 18,
    fontWeight: "600",
  },
  sub: {
    color: "#a1a1aa",
    fontSize: 14,
    textAlign: "center",
    marginBottom: 8,
  },
  primaryBtn: {
    backgroundColor: "#7057F5",
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 10,
  },
  primaryBtnText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "600",
  },
  cancelBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  cancelBtnText: {
    color: "#d4d4d8",
    fontSize: 14,
  },
  cameraWrap: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 64,
    backgroundColor: "rgba(0,0,0,0.28)",
  },
  overlayHint: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "600",
  },
  frame: {
    width: 240,
    height: 240,
    borderWidth: 2,
    borderColor: "#ffffff",
    borderRadius: 20,
    backgroundColor: "transparent",
  },
  closePill: {
    backgroundColor: "rgba(24,24,27,0.82)",
    paddingHorizontal: 26,
    paddingVertical: 10,
    borderRadius: 999,
  },
  closePillText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "600",
  },
});

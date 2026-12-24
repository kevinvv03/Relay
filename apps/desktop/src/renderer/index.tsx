import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { applyAppearance, loadAppearance } from "./app/appearance";

applyAppearance(loadAppearance());

createRoot(document.getElementById("root")!).render(<App />);

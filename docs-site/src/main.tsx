import { hydrateRoot, createRoot } from "react-dom/client";
import { Site } from "./site";
import "./ui.css";

const root = document.getElementById("root");
if (root) {
  if (root.childElementCount > 0) {
    hydrateRoot(root, <Site />);
  } else {
    createRoot(root).render(<Site />);
  }
}

import { createRoot } from "react-dom/client";
import { WriterApp } from "./WriterApp";
import "./desktop.css";
import "./letters.css";

const root = document.getElementById("root");
if (root) createRoot(root).render(<WriterApp />);

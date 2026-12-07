import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { PrimeAuthProvider } from "./PrivyAuth";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PrimeAuthProvider>
      <App />
    </PrimeAuthProvider>
  </StrictMode>
);

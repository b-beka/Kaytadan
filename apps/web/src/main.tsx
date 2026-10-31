import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./App";
import { applyLook, loadLook } from "./lib/look";
import { seedIfFirstRun } from "./lib/seed";
import { UiProvider } from "./lib/ui";
import { AccountProvider } from "./lib/account";
import { SyncProvider } from "./lib/sync";
import { EnrichProvider } from "./lib/enrich";

applyLook(loadLook());

seedIfFirstRun()
  .catch((e) => console.error("seed failed", e))
  .finally(() => {
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <UiProvider>
          <AccountProvider>
            <SyncProvider>
              <EnrichProvider>
                <App />
              </EnrichProvider>
            </SyncProvider>
          </AccountProvider>
        </UiProvider>
      </StrictMode>,
    );
  });

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

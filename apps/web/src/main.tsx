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
import { initPwa } from "./lib/pwa";
import { watchKeyboard } from "./lib/keyboard";
import { clearDeletedDocs } from "./lib/docs";

applyLook(loadLook());
initPwa();
watchKeyboard();
clearDeletedDocs().catch(() => {});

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


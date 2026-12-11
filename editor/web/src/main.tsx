import { createRoot } from "react-dom/client"
import "./index.css"
import App from "./App.tsx"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"

createRoot(document.getElementById("root")!).render(
  <TooltipProvider delayDuration={300}>
    <App />
    <Toaster position="bottom-right" />
  </TooltipProvider>,
)

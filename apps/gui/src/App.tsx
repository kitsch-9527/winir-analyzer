import { Suspense, lazy } from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";

import { TooltipProvider } from "~/components/ui/tooltip";
import { ErrorBoundary } from "~/components/ErrorBoundary";

const IndexPage = lazy(() => import("~/routes/index"));
const DataPage = lazy(() => import("~/routes/data"));
const ToolsIndex = lazy(() => import("~/routes/tools"));
const ToolDetail = lazy(() => import("~/routes/tools/detail"));

function LoadingFallback() {
  return (
    <div className="flex items-center justify-center h-full">
      <div className="animate-spin w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full" />
    </div>
  );
}

function App() {
  return (
    <BrowserRouter>
      <div className="h-screen flex flex-col">
        <main className="flex-1 overflow-hidden">
          <ErrorBoundary title="应用渲染出错">
            <Suspense fallback={<LoadingFallback />}>
              <TooltipProvider>
                <Routes>
                  <Route path="/" element={<IndexPage />} />
                  <Route path="/data" element={<DataPage />} />
                  <Route path="/tools" element={<ToolsIndex />} />
                  <Route path="/tools/:id" element={<ToolDetail />} />
                </Routes>
              </TooltipProvider>
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </BrowserRouter>
  );
}

export default App;

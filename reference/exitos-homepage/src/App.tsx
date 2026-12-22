import React from "react";
import { Routes, Route } from "react-router-dom";
import Landing from "./pages/Landing";

// The THYRON homepage only, copied unchanged from SOVEREIGN services/exit-web.
const App: React.FC = () => (
  <Routes>
    <Route path="*" element={<Landing />} />
  </Routes>
);
export default App;

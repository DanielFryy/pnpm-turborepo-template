import type { Metadata } from "next";

import Home from "@/components/Home/Home";

export const metadata: Metadata = { title: "Docs | Turborepo", description: "Turborepo docs starter." };

const HomePage = () => {
  return <Home />;
};

export default HomePage;

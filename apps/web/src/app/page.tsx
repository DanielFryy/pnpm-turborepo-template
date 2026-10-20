import type { Metadata } from "next";

import Home from "@/components/Home/Home";

export const metadata: Metadata = { title: "Web | Turborepo", description: "Turborepo web starter." };

const HomePage = () => {
  return <Home />;
};

export default HomePage;

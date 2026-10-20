import { Button } from "@repo/ui/components/button";
import Image from "next/image";

import { deployUrl, examplesUrl } from "./Home.helpers";
import styles from "@/app/page.module.css";
import ThemeImage from "@/components/ThemeImage/ThemeImage";

const Home = () => {
  const { page, main, logo, primary, ctas, secondary, footer } = styles;

  return (
    <div className={page}>
      <main className={main}>
        <ThemeImage
          className={logo}
          srcLight="turborepo-dark.svg"
          srcDark="turborepo-light.svg"
          alt="Turborepo logo"
          width={180}
          height={38}
          priority
        />
        <ol>
          <li>
            Get started by editing <code>apps/docs/app/page.tsx</code>
          </li>
          <li>Save and see your changes instantly.</li>
        </ol>

        <div className={ctas}>
          <a className={primary} href={deployUrl} target="_blank" rel="noopener noreferrer">
            <Image className={logo} src="/vercel.svg" alt="Vercel logomark" width={20} height={20} />
            Deploy now
          </a>
          <a
            href="https://turborepo.com/docs?utm_source"
            target="_blank"
            rel="noopener noreferrer"
            className={secondary}
          >
            Read our docs
          </a>
        </div>
        <Button variant="outline" size="lg">
          Open alert
        </Button>
      </main>
      <footer className={footer}>
        <a href={examplesUrl} target="_blank" rel="noopener noreferrer">
          <Image aria-hidden src="/window.svg" alt="Window icon" width={16} height={16} />
          Examples
        </a>
        <a href="https://turborepo.com?utm_source=create-turbo" target="_blank" rel="noopener noreferrer">
          <Image aria-hidden src="/globe.svg" alt="Globe icon" width={16} height={16} />
          Go to turborepo.com →
        </a>
      </footer>
    </div>
  );
};

export default Home;

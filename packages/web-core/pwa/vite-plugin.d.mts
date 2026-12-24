/** An application's install settings: THYRON's are in packages/ui/brand/pwa.mjs. */
export interface PwaIcon { src: string; sizes: string; type: string; purpose: 'any' | 'maskable' }
export interface PwaBrand {
  readonly name: string;
  readonly shortName: string;
  readonly themeColor: { readonly light: string; readonly dark: string };
  readonly backgroundColor: string;
  /** Absolute directory of the icon files. */
  readonly iconsDir: string;
  readonly icons: readonly PwaIcon[];
  readonly appleTouchIcon: string;
  /** The browser-tab icon, relative to the site root (default icons/icon.svg). */
  readonly favicon?: string;
}
export interface WebManifest {
  id: string; name: string; short_name: string; start_url: string; scope: string; display: string;
  background_color: string; theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
}
export declare function webManifest(brand: PwaBrand): WebManifest;
export declare function serviceWorkerSource(fileNames: string[]): string;
/** A Vite plugin (typed loosely so this package needs no dependency on Vite). */
export declare function thyronPwa(brand: PwaBrand): { name: string } & Record<string, unknown>;
